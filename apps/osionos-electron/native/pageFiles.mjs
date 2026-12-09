// One workspace folder answered as the bridge's page store (groot ADR 0092): every page is a
// `.omd` file written by the app's own codec, a child page lives in `<Parent>/` beside
// `<Parent>.omd`, and the folder is re-read (by content hash) before any answer is trusted.
// Server-owned keys ride in the front matter next to the codec's: sort_order, archived_at,
// updated_at, version. When Markdown cannot carry a page's blocks exactly, the blocks are kept
// as `asap_content` with the hash of the body they belong to; an outside edit of that body
// changes the hash and the edited Markdown wins.
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, renameSync, statSync } from "node:fs";
import { posix } from "node:path";
import { ConflictError, MAX_DEPTH, hashOf, portableName, readPage, resolveInside, scanWorkspace, sweepTemps, uniqueName, writePage } from "./workspaceFs.mjs";

export class ApiError extends Error {
  constructor(status, body) { super(body?.error || body?.code || `http ${status}`); this.status = status; this.body = body; }
}

const PAGE_FIELDS = ["title", "icon", "cover", "coverPosition", "coverHeight", "coverWidth", "visibility", "surface", "databaseId",
  "isTemplate", "isDefaultTemplate", "templateSurface", "recurrence", "properties", "sortOrder", "archivedAt"];

function canonical(value) {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value && typeof value === "object") {
    return `{${Object.keys(value).filter((k) => value[k] !== undefined).sort().map((k) => `${JSON.stringify(k)}:${canonical(value[k])}`).join(",")}}`;
  }
  return JSON.stringify(value) ?? "null";
}

const childDirOf = (rel) => rel.slice(0, -".omd".length);
const parentRelOf = (rel) => (posix.dirname(rel) === "." ? null : `${posix.dirname(rel)}.omd`);

// The exact block list a page was saved with, kept in its front matter: served only when it is a
// well-formed block tree no deeper than MAX_DEPTH, with link fields cleaned as the Markdown path
// cleans them (F13: a synced file is untrusted). Anything else falls back to the body.
function isBlockList(list, depth = 0) {
  return Array.isArray(list) && depth < MAX_DEPTH && list.every((b) => b !== null && typeof b === "object" && !Array.isArray(b)
    && typeof b.id === "string" && typeof b.type === "string" && (b.children === undefined || isBlockList(b.children, depth + 1)));
}

export function openWorkspace({ root, workspaceId, ownerId, codec, trash, now = () => new Date().toISOString() }) {
  sweepTemps(root);
  const parsedByHash = new Map(); // hash → {meta, page, content, body}: a re-scan re-parses only what changed
  let entries = new Map();        // served id → {id, fileId, rel, hash}
  // F16: ids whose file changed or vanished since the last takeChanges(), whoever rescanned.
  // The app's own writes are absorbed where they happen (create, patch, remove), never reported.
  const changed = new Set(), removed = new Set();
  let primed = false;

  function parse(text, hash) {
    const cached = parsedByHash.get(hash);
    if (cached) return cached;
    const split = codec.splitFrontMatter(text);
    const meta = split.meta || {};
    const parsed = codec.fileToPage(text);
    const keep = meta.asap_body_hash === hashOf(split.body) && isBlockList(meta.asap_content);
    const value = { meta, patch: parsed.patch || {}, content: keep ? codec.sanitizeLinkBlockFields(meta.asap_content) : parsed.content, body: split.body };
    parsedByHash.set(hash, value);
    return value;
  }

  // F3: a page id found in several files keeps every file; the extras are served under their
  // own ids so both stay visible, and their own file keeps the id it was written with.
  function reconcile() {
    const scan = scanWorkspace(root);
    const next = new Map();
    for (const [fileId, files] of scan.byId) {
      files.forEach((file, i) => {
        const id = i === 0 ? fileId : `${fileId}~copy-${hashOf(file.rel).slice(0, 8)}`;
        next.set(id, { id, fileId, rel: file.rel, hash: file.hash });
      });
    }
    for (const rel of scan.withoutId) adopt(rel, next);
    if (primed) {
      for (const [id, e] of next) if (entries.get(id)?.hash !== e.hash) { changed.add(id); removed.delete(id); }
      for (const id of entries.keys()) if (!next.has(id)) { removed.add(id); changed.delete(id); }
    }
    primed = true;
    entries = next;
    return { pages: entries.size, duplicates: scan.duplicates };
  }

  // A hand-made .omd without an id gets one written into it, once: identity lives in the file.
  function adopt(rel, into) {
    const abs = resolveInside(root, rel);
    const { text, hash } = readPage(abs);
    const split = codec.splitFrontMatter(text);
    const id = randomUUID();
    const title = split.meta?.title ?? posix.basename(childDirOf(rel));
    try {
      const written = writePage(abs, codec.joinFrontMatter({ ...(split.meta || {}), id, title }, split.body), { expectHash: hash });
      into.set(id, { id, fileId: id, rel, hash: written });
    } catch (e) { if (!(e instanceof ConflictError)) throw e; }
  }

  function entryOf(id) {
    const entry = entries.get(String(id));
    if (!entry) throw new ApiError(404, { error: "not_found" });
    return entry;
  }

  function relToId() { return new Map([...entries.values()].map((e) => [e.rel, e.id])); }

  function pageOf(entry, withContent, byRel = relToId()) {
    const { text, hash } = readPage(resolveInside(root, entry.rel));
    if (hash !== entry.hash) entry.hash = hash;
    const { meta, patch, content } = parse(text, hash);
    const parentRel = parentRelOf(entry.rel);
    const page = {
      _id: entry.id, title: "Untitled", workspaceId, ownerId, visibility: "private", collaborators: [],
      parentPageId: parentRel ? byRel.get(parentRel) ?? null : null,
      sortOrder: Number.isFinite(meta.sort_order) ? meta.sort_order : 0, databaseId: null,
      archivedAt: typeof meta.archived_at === "string" ? meta.archived_at : null,
      properties: [], isTemplate: false, isDefaultTemplate: false, recurrence: null, ...patch,
      updatedAt: typeof meta.updated_at === "string" ? meta.updated_at : statSync(resolveInside(root, entry.rel)).mtime.toISOString(),
      contentVersion: Number.isInteger(meta.version) ? meta.version : 0,
    };
    if (withContent) page.content = content ?? [];
    return page;
  }

  // The codec writes what Markdown can hold; asap_content keeps the rest (see the header).
  function fileTextOf(page, fileId) {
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

  function folderFor(parentPageId) {
    if (!parentPageId) return "";
    const parent = entryOf(parentPageId);
    const dir = childDirOf(parent.rel);
    mkdirSync(resolveInside(root, dir), { recursive: true });
    return dir;
  }

  const siblingsIn = (dir, except) => readdirSync(dir ? resolveInside(root, dir) : root).filter((n) => n !== except);
  const joinRel = (dir, name) => (dir ? `${dir}/${name}` : name);

  // Moves the file and its children's folder together; a title change is a move in place.
  function relocate(entry, dir, title) {
    const current = posix.basename(entry.rel);
    const sameDir = posix.dirname(entry.rel) === (dir || ".");
    const name = uniqueName(portableName(title), ".omd", siblingsIn(dir, sameDir ? current : undefined));
    const rel = joinRel(dir, name);
    if (rel === entry.rel) return;
    renameSync(resolveInside(root, entry.rel), resolveInside(root, rel));
    const oldKids = resolveInside(root, childDirOf(entry.rel));
    if (existsSync(oldKids)) renameSync(oldKids, resolveInside(root, childDirOf(rel)));
    reconcile();
  }

  function isUnder(id, ancestorId) {
    const byRel = relToId();
    for (let rel = entryOf(id).rel; rel; rel = parentRelOf(rel)) if (byRel.get(rel) === ancestorId) return true;
    return false;
  }

  return {
    reconcile,
    takeChanges() {
      const out = { changed: [...changed], removed: [...removed] };
      changed.clear(); removed.clear();
      return out;
    },
    list() { reconcile(); const byRel = relToId(); return [...entries.values()].map((e) => pageOf(e, false, byRel)); },
    get(id) { reconcile(); return pageOf(entryOf(id), true); },

    create(body = {}) {
      reconcile();
      const id = typeof body.id === "string" && body.id ? body.id : randomUUID();
      if (entries.has(id)) {
        const existing = pageOf(entryOf(id), true);
        if (existing.title === (body.title ?? existing.title) && existing.parentPageId === (body.parentPageId ?? null)) return { status: 200, page: existing };
        throw new ApiError(409, { error: "id_conflict" });
      }
      const dir = folderFor(body.parentPageId);
      const page = { _id: id, workspaceId, ownerId, title: body.title ?? "", content: Array.isArray(body.content) ? body.content : [],
        sortOrder: 0, updatedAt: now(), contentVersion: 0 };
      for (const key of PAGE_FIELDS) if (body[key] !== undefined && key !== "title") page[key] = body[key];
      const rel = joinRel(dir, uniqueName(portableName(page.title), ".omd", siblingsIn(dir)));
      writePage(resolveInside(root, rel), fileTextOf(page, id), { expectHash: null });
      reconcile();
      changed.delete(id);
      return { status: 201, page: pageOf(entryOf(id), true) };
    },

    patch(id, body = {}) {
      reconcile();
      const entry = entryOf(id);
      const page = pageOf(entry, true);
      if (body.content !== undefined) {
        if (!Array.isArray(body.content)) throw new ApiError(400, { error: "content_not_array" });
        if (body.baseVersion !== undefined && body.baseVersion !== page.contentVersion) {
          throw new ApiError(409, { code: "version_conflict", details: { version: page.contentVersion, content: page.content } });
        }
        page.content = body.content;
        page.contentVersion += 1;
      }
      for (const key of PAGE_FIELDS) if (body[key] !== undefined) page[key] = body[key];
      if (body.parentPageId !== undefined && body.parentPageId !== page.parentPageId) {
        if (body.parentPageId && (body.parentPageId === entry.id || isUnder(body.parentPageId, entry.id))) throw new ApiError(400, { error: "parent_cycle" });
        relocate(entry, folderFor(body.parentPageId), page.title);
      } else if (body.title !== undefined) relocate(entry, posix.dirname(entry.rel) === "." ? "" : posix.dirname(entry.rel), page.title);
      page.updatedAt = now();
      const moved = entries.get(entry.id) ?? entry;
      try {
        moved.hash = writePage(resolveInside(root, moved.rel), fileTextOf(page, moved.fileId), { expectHash: moved.hash });
      } catch (e) {
        if (!(e instanceof ConflictError)) throw e;
        reconcile();
        const fresh = pageOf(entryOf(id), true);
        throw new ApiError(409, { code: "version_conflict", details: { version: fresh.contentVersion, content: fresh.content } });
      }
      return { ok: true, updatedAt: page.updatedAt, version: page.contentVersion };
    },

    // F4: the OS trash, never a hidden folder: the owner restores from where they always do.
    async remove(id) {
      reconcile();
      const entry = entryOf(id);
      const deletedIds = [...entries.values()].filter((e) => e.id === entry.id || isUnder(e.id, entry.id)).map((e) => e.id);
      const kids = resolveInside(root, childDirOf(entry.rel));
      await trash(resolveInside(root, entry.rel));
      if (existsSync(kids)) await trash(kids);
      reconcile();
      for (const gone of deletedIds) removed.delete(gone);
      return { ok: true, deletedIds };
    },

    // The owner's to_do blocks, nested ones included, as the bridge's osionos_tasks rows
    // (models/osionos-tasks-migration.sql): a non-boolean `checked` is false, a bad dueAt null.
    tasks() {
      reconcile();
      const rows = [];
      const walk = (blocks, page, depth = 0) => {
        if (depth > MAX_DEPTH) return;
        for (const b of Array.isArray(blocks) ? blocks : []) {
          if (b?.type === "to_do" && b.id) {
            const due = typeof b.dueAt === "string" && !Number.isNaN(Date.parse(b.dueAt)) ? new Date(b.dueAt).toISOString() : null;
            rows.push({ page_id: page._id, block_id: b.id, workspace_id: workspaceId, content: typeof b.content === "string" ? b.content : "", checked: b.checked === true, due_at: due, updated_at: page.updatedAt });
          }
          walk(b?.children, page, depth + 1);
        }
      };
      for (const entry of entries.values()) { const page = pageOf(entry, true); walk(page.content, page); }
      return rows;
    },

    // Caveat: a linear scan of every page's title and Markdown body: fine for thousands of
    // pages, not for 100 000 (the `.asap/` index is the upgrade, ADR 0092 Open).
    search(q, limit = 12) {
      const needle = String(q ?? "").trim().toLowerCase();
      if (!needle) return [];
      reconcile();
      const byRel = relToId();
      const hits = [];
      for (const entry of entries.values()) {
        const page = pageOf(entry, true, byRel);
        const body = parsedByHash.get(entry.hash)?.body ?? "";
        const at = body.toLowerCase().indexOf(needle);
        if (!String(page.title).toLowerCase().includes(needle) && at === -1) continue;
        hits.push(at === -1 ? page : { ...page, snippet: body.slice(Math.max(0, at - 40), at + needle.length + 40).replace(/\s+/g, " ").trim() });
        if (hits.length >= limit) break;
      }
      return hits;
    },
  };
}
