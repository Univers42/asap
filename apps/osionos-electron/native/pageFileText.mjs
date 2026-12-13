// The text the store writes for a page (groot ADR 0092): the codec writes what Markdown can hold,
// and when Markdown cannot carry the blocks exactly, asap_content keeps them with the hash of the
// body they belong to, so an outside edit of that body makes the edited Markdown win.
import { hashOf } from "./workspaceFs.mjs";

function canonical(value) {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value && typeof value === "object") {
    return `{${Object.keys(value).filter((k) => value[k] !== undefined).sort().map((k) => `${JSON.stringify(k)}:${canonical(value[k])}`).join(",")}}`;
  }
  return JSON.stringify(value) ?? "null";
}

export function fileTextOf(codec, page, fileId) {
  const content = page.content ?? [];
  let text = codec.pageToFile({ ...page, _id: fileId, content });
  if (!text.startsWith("---\n")) text = codec.joinFrontMatter({ id: fileId, title: page.title, surface: page.surface }, "");
  const split = codec.splitFrontMatter(text);
  const meta = { ...split.meta, id: fileId, sort_order: page.sortOrder ?? 0, updated_at: page.updatedAt, version: page.contentVersion ?? 0 };
  if (page.archivedAt) meta.archived_at = page.archivedAt;
  const back = codec.fileToPage(text, { ...page, content }).content;
  if (canonical(back) !== canonical(content)) Object.assign(meta, { asap_content: content, asap_body_hash: hashOf(split.body) });
  return codec.joinFrontMatter(meta, split.body);
}
