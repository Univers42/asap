// What the files edition's store keeps of a page between requests (groot ruling
// asap-local-rows-ruling-2026-12-09, RW1): the front-matter keys the server owns, the codec's
// page fields, the page's to_do blocks and the pages it mentions; never its content or body, so a workspace of
// 100 000 rows stays small. get() and patch() read and parse their own file.
// Also the task and link rows the store answers from those summaries alone.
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

// The pages a page mentions inline, as the editor writes a mention (`[[page:<id>]]`), once each
// and the first MAX_LINKS of them: a synced page must not grow main's memory without bound (EB1).
// Caveat: only a block's `content` string is read, nested blocks included. A mention kept
// anywhere else (a table cell, a database property), one past a page's first 256, or one whose id
// is not 1 to 128 letters, digits, `_` or `-` is not seen, so that link is missing from the graph;
// nothing is ever reported that the page does not hold.
const PAGE_MENTION = /\[\[page:([A-Za-z0-9_-]{1,128})\]\]/g;
export const MAX_LINKS = 256;
export function linksOf(blocks, depth = 0, out = new Set()) {
  if (depth > MAX_DEPTH) return out;
  for (const b of Array.isArray(blocks) ? blocks : []) {
    if (typeof b?.content === "string") {
      for (const hit of b.content.matchAll(PAGE_MENTION)) {
        if (out.size >= MAX_LINKS) return out;
        out.add(hit[1]);
      }
    }
    linksOf(b?.children, depth + 1, out);
  }
  return out;
}

export function summaryOf({ meta, patch, content }) {
  const { sort_order, archived_at, updated_at, version } = meta;
  return { meta: { sort_order, archived_at, updated_at, version }, patch, todos: todosOf(content), links: [...linksOf(content)] };
}

// The owner's to_do blocks as the bridge's osionos_tasks rows, from the store's summaries (RW11):
// `files` maps a page's path to its summary, `pageOf` gives the served page of an entry.
export function taskRows({ entries, files, pageOf, workspaceId }) {
  const rows = [];
  for (const entry of entries) {
    const { todos } = files.get(entry.rel);
    const updatedAt = todos.length ? pageOf(entry).updatedAt : null;
    for (const t of todos) rows.push({ page_id: entry.id, block_id: t.block_id, workspace_id: workspaceId, content: t.content, checked: t.checked, due_at: t.due_at, updated_at: updatedAt });
  }
  return rows;
}

// The inline [[page:]] mentions as the bridge's osionos_page_links rows, from the summaries.
// A folder read by another deriver (a database's rows) keeps no mentions.
// The first `limit` of them: a caller that bounds its answer never builds the rest.
export function linkRows(entries, files, limit = Infinity) {
  const rows = [];
  for (const entry of entries) {
    for (const target of files.get(entry.rel).links ?? []) {
      if (rows.length >= limit) return rows;
      rows.push({ source: entry.id, target });
    }
  }
  return rows;
}
