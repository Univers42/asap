// What the files edition's store keeps of a page between requests (groot ruling
// asap-local-rows-ruling-2026-12-09, RW1): the front-matter keys the server owns, the codec's
// page fields and the page's to_do blocks; never its content or body, so a workspace of
// 100 000 rows stays small. get() and patch() read and parse their own file.
import { MAX_DEPTH, hashOf } from "./workspaceFs.mjs";

// The exact block list a page was saved with, kept in its front matter: served only when it is a
// well-formed block tree no deeper than MAX_DEPTH, with link fields cleaned as the Markdown path
// cleans them (F13: a synced file is untrusted). Anything else falls back to the body.
function isBlockList(list, depth = 0) {
  return Array.isArray(list) && depth < MAX_DEPTH && list.every((b) => b !== null && typeof b === "object" && !Array.isArray(b)
    && typeof b.id === "string" && typeof b.type === "string" && (b.children === undefined || isBlockList(b.children, depth + 1)));
}

// A page file parsed whole: front matter, the codec's page fields, the blocks and the body.
export function parsePage(codec, text) {
  const split = codec.splitFrontMatter(text);
  const meta = split.meta || {};
  const parsed = codec.fileToPage(text);
  const keep = meta.asap_body_hash === hashOf(split.body) && isBlockList(meta.asap_content);
  return { meta, patch: parsed.patch || {}, content: keep ? codec.sanitizeLinkBlockFields(meta.asap_content) : parsed.content, body: split.body };
}

// The page's to_do blocks, nested ones included, as the bridge's osionos_tasks columns
// (models/osionos-tasks-migration.sql): a non-boolean `checked` is false, a bad dueAt null.
export function todosOf(blocks, depth = 0, out = []) {
  if (depth > MAX_DEPTH) return out;
  for (const b of Array.isArray(blocks) ? blocks : []) {
    if (b?.type === "to_do" && b.id) {
      const due = typeof b.dueAt === "string" && !Number.isNaN(Date.parse(b.dueAt)) ? new Date(b.dueAt).toISOString() : null;
      out.push({ block_id: b.id, content: typeof b.content === "string" ? b.content : "", checked: b.checked === true, due_at: due });
    }
    todosOf(b?.children, depth + 1, out);
  }
  return out;
}

export function summaryOf({ meta, patch, content }) {
  const { sort_order, archived_at, updated_at, version } = meta;
  return { meta: { sort_order, archived_at, updated_at, version }, patch, todos: todosOf(content) };
}
