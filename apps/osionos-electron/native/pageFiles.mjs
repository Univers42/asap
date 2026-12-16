// One workspace folder answered as the bridge's page store (groot ADR 0092): every page is a
// `.omd` file written by the app's own codec, a child page lives in `<Parent>/` beside
// `<Parent>.omd`. Between requests the store keeps each file's stat key, hash and summary
// (pageSummary.mjs); a pass re-reads only files whose key changed, and while the folder watcher
// is healthy with no event pending, no pass runs on the request path at all (ruling
// asap-local-rows-ruling-2026-12-09, RW1-RW4).
// Server-owned keys ride in the front matter next to the codec's: sort_order, archived_at,
// updated_at, version. When Markdown cannot carry a page's blocks exactly, the blocks are kept
// as `asap_content` with the hash of the body they belong to; an outside edit of that body
// changes the hash and the edited Markdown wins.
import { randomUUID } from "node:crypto";
import { accessSync, constants, existsSync, mkdirSync, readdirSync, renameSync } from "node:fs";
import { posix } from "node:path";
import { ConflictError, TooLargeError, hashOf, portableName, readPage, resolveInside, scanWorkspace, sweepTemps, uniqueName, writePage } from "./workspaceFs.mjs";
import { parsePage, summaryOf } from "./pageSummary.mjs";
import { fileTextOf } from "./pageFileText.mjs";
import { searchPages } from "./pageSearch.mjs";
export class ApiError extends Error {
  constructor(status, body) { super(body?.error || body?.code || `http ${status}`); this.status = status; this.body = body; }
}
const PAGE_FIELDS = ["title", "icon", "cover", "coverPosition", "coverHeight", "coverWidth", "visibility", "surface", "databaseId",
  "isTemplate", "isDefaultTemplate", "templateSurface", "recurrence", "properties", "sortOrder", "archivedAt"];
const childDirOf = (rel) => rel.slice(0, -".omd".length);
const parentRelOf = (rel) => (posix.dirname(rel) === "." ? null : `${posix.dirname(rel)}.omd`);
// Caveat: root normally passes W_OK and a chmod before rename can invalidate this answer.
const isWritable = (abs) => { try { accessSync(abs, constants.W_OK); return true; } catch { return false; } };
// external: externalPages.mjs rules for a folder the owner attached (ADR 0100); nothing swept there.
export function openWorkspace({ root, workspaceId, ownerId, codec, trash, now = () => new Date().toISOString(), external = null }) {
  if (!external) sweepTemps(root);
  let files = new Map();   // rel → {key, hash, id, mtime, meta, patch, todos}, from the last pass
  let entries = new Map(); // served id → {id, fileId, rel, hash}
  let byRel = new Map();   // rel → served id
  // F16: ids whose file changed or vanished since the last takeChanges(), whoever rescanned.
  // The app's own writes are absorbed where they happen (create, patch, remove), never reported.
  const changed = new Set(), removed = new Set();
  let primed = false, stale = false;
  // RW3: watched = the folder watcher is running; fresh = no event arrived since the last pass.
  // Caveat: an event the OS drops (inotify limits, network shares) leaves the store fresh but
  // wrong until the periodic pass; a write on that page answers 409 (RW5), never overwrites.
  let watched = false, fresh = false;
  // The last list(), shared until a pass or a write changes a page (callers must not mutate it):
  // a fresh array per request held 648 MiB RSS at 100 000 rows (rows bench, 2026-12-09).
  let listed = null;
  const ensureFresh = () => { if (!fresh) reconcile(); };
  // Caveat: a chmod alone changes neither mtime nor size, so the list row's flag can lag until
  // the page is opened (getPage re-checks) or its content changes.
  const baseDerive = external?.derive ?? ((text) => summaryOf(parsePage(codec, text)));
  const derive = (text, abs) => ({ ...baseDerive(text), writable: isWritable(abs) });
  // F3: a page id found in several files keeps every file; the extras are served under their
  // own ids so both stay visible, and their own file keeps the id it was written with.
  function reconcile() {
    const scan = scanned();
    if (!scan) return { pages: entries.size, duplicates: [], stale };
    const unchanged = scan.files.size === files.size && [...scan.files].every(([rel, f]) => files.get(rel) === f);
    files = scan.files;
    const next = new Map();
    for (const [fileId, files] of scan.byId) {
      files.forEach((file, i) => {
        const id = i === 0 ? fileId : `${fileId}~copy-${hashOf(file.rel).slice(0, 8)}`;
        next.set(id, { id, fileId, rel: file.rel, hash: file.hash });
      });
    }
    for (const rel of scan.withoutId) (external ? external.serveUnstamped(rel, files.get(rel).hash, next) : adopt(rel, next));
    if (primed) {
      for (const [id, e] of next) if (entries.get(id)?.hash !== e.hash) { changed.add(id); removed.delete(id); }
      for (const id of entries.keys()) if (!next.has(id)) { removed.add(id); changed.delete(id); }
    }
    primed = true;
    entries = next;
    byRel = new Map([...entries.values()].map((e) => [e.rel, e.id]));
    fresh = watched;
    if (!unchanged) listed = null;
    return { pages: entries.size, duplicates: scan.duplicates };
  }
  // LF41: past the cap a first pass refuses the folder; a later one keeps the pages it served and
  // reports no change, so a build dropped into the folder never reads as every page deleted.
  function scanned() {
    try {
      stale = false;
      return scanWorkspace(root, { derive, cap: external?.cap, reuse: (rel, key) => { const f = files.get(rel); return f?.key === key ? f : null; } });
    } catch (e) {
      if (!(e instanceof TooLargeError)) throw e;
      stale = true;
      if (!primed) throw new ApiError(409, { error: "workspace_too_large", ...e.counts });
      fresh = watched;
      return null;
    }
  }
  // A hand-made .omd without an id gets one written into it, once: identity lives in the file.
  function adopt(rel, into) {
    const abs = resolveInside(root, rel);
    const { text, hash } = readPage(abs);
    const split = codec.splitFrontMatter(text);
    const prior = entries.get(byRel.get(rel));
    const id = prior?.unstamped && !into.has(prior.id) ? prior.id : randomUUID();
    const title = split.meta?.title ?? posix.basename(childDirOf(rel));
    try {
      const adopted = codec.joinFrontMatter({ ...(split.meta || {}), id, title }, split.body);
      const written = writePage(abs, adopted, { expectHash: hash });
      listed = null;
      into.set(id, { id, fileId: id, rel, hash: written });
      files.set(rel, { ...files.get(rel), key: null, hash: written, id, ...derive(adopted, abs) });
    } catch (e) {
      if (e instanceof ConflictError) return;
      if (!["EACCES", "EPERM", "EROFS"].includes(e.code)) throw e;
      into.set(id, { id, fileId: id, rel, hash, unstamped: true });
      files.get(rel).writable = false;
    }
  }
  function entryOf(id) {
    const entry = entries.get(String(id));
    if (!entry) throw new ApiError(404, { error: "not_found" });
    return entry;
  }
  // The app's own write: the store learns it here, without a pass. key null makes the next pass
  // read the file once more, so the stat key it keeps is the one after this write.
  function absorb(entry, text, hash) {
    listed = null;
    entry.hash = hash;
    entries.set(entry.id, entry);
    byRel.set(entry.rel, entry.id);
    files.set(entry.rel, { key: null, hash, id: entry.fileId, mtime: now(), ...derive(text, resolveInside(root, entry.rel)) });
  }
  // The file as it is on disk now, parsed whole (get, patch, search).
  function readFull(entry) {
    const abs = resolveInside(root, entry.rel);
    const { text, hash } = readPage(abs);
    return { text, hash, writable: (external || !entry.unstamped) && isWritable(abs), ...parsePage(codec, text) };
  }
  // A change no pass has seen (a dropped event): serve it, report it, stop trusting the cache.
  function missed(entry, full) {
    absorb(entry, full.text, full.hash);
    changed.add(entry.id);
    fresh = false;
  }
  function pageOf(entry, full = null) {
    const file = files.get(entry.rel);
    const { meta, patch } = full ?? file;
    const parentRel = parentRelOf(entry.rel);
    const page = {
      _id: entry.id, title: "Untitled", workspaceId, ownerId, visibility: "private", collaborators: [],
      parentPageId: parentRel ? byRel.get(parentRel) ?? null : null,
      sortOrder: Number.isFinite(meta.sort_order) ? meta.sort_order : 0, databaseId: null,
      archivedAt: typeof meta.archived_at === "string" ? meta.archived_at : null,
      properties: [], isTemplate: false, isDefaultTemplate: false, recurrence: null, ...patch,
      updatedAt: typeof meta.updated_at === "string" ? meta.updated_at : file?.mtime ?? now(),
      contentVersion: Number.isInteger(meta.version) ? meta.version : 0,
    };
    if (full) page.content = full.content ?? [];
    page.fileReadOnly = file?.lossy ? "lossy_file" : (full ? full.writable : file?.writable !== false) ? null : "os_read_only";
    return page;
  }
  function getPage(id) {
    const entry = entryOf(id);
    const full = readFull(entry);
    if (full.hash !== entry.hash) missed(entry, full);
    else if (files.get(entry.rel)?.writable !== full.writable) { files.get(entry.rel).writable = full.writable; listed = null; }
    return pageOf(entry, full);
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
    const sameDir = posix.dirname(entry.rel) === (dir || ".");
    const name = uniqueName(portableName(title), ".omd", siblingsIn(dir, sameDir ? posix.basename(entry.rel) : undefined));
    const rel = joinRel(dir, name);
    if (rel === entry.rel) return;
    if (external) beforeExternalMove(entry, rel);
    renameSync(resolveInside(root, entry.rel), resolveInside(root, rel));
    const oldKids = resolveInside(root, childDirOf(entry.rel));
    if (existsSync(oldKids)) renameSync(oldKids, resolveInside(root, childDirOf(rel)));
    reconcile();
  }

  const refuse = (code) => { if (code) throw new ApiError(409, { error: code }); };
  // LF44: no folder of other files travels or is landed on; LF42: an unstamped page has its id
  // written before the move, since the derived id follows the path.
  function beforeExternalMove(entry, rel) {
    refuse(external.moveRefusal(childDirOf(entry.rel), childDirOf(rel)));
    if (!entry.unstamped) return;
    const text = external.stamped(readFull(entry).text, entry.fileId, entry.rel);
    if (text) absorb(entry, text, writePage(resolveInside(root, entry.rel), text, { expectHash: entry.hash }));
  }

  function isUnder(id, ancestorId) {
    for (let rel = entryOf(id).rel; rel; rel = parentRelOf(rel)) if (byRel.get(rel) === ancestorId) return true;
    return false;
  }

  return {
    reconcile,
    // The folder watcher's half of RW3 (workspaceWatch.mjs).
    setWatched(on) { watched = on; if (!on) fresh = false; },
    invalidate() { fresh = false; },
    stale: () => stale,
    idOf(rel) { ensureFresh(); return byRel.get(rel) ?? null; },
    takeChanges() { const out = { changed: [...changed], removed: [...removed] }; changed.clear(); removed.clear(); return out; },
    list() { ensureFresh(); return (listed ??= [...entries.values()].map((e) => pageOf(e))); },
    get(id) { ensureFresh(); return getPage(id); },

    create(body = {}) {
      ensureFresh();
      const id = typeof body.id === "string" && body.id ? body.id : randomUUID();
      if (entries.has(id)) {
        const existing = getPage(id);
        if (existing.title === (body.title ?? existing.title) && existing.parentPageId === (body.parentPageId ?? null)) return { status: 200, page: existing };
        throw new ApiError(409, { error: "id_conflict" });
      }
      const dir = folderFor(body.parentPageId);
      const page = { _id: id, workspaceId, ownerId, title: body.title ?? "", content: Array.isArray(body.content) ? body.content : [],
        sortOrder: 0, updatedAt: now(), contentVersion: 0 };
      for (const key of PAGE_FIELDS) if (body[key] !== undefined && key !== "title") page[key] = body[key];
      const rel = joinRel(dir, uniqueName(portableName(page.title), ".omd", siblingsIn(dir)));
      const text = fileTextOf(codec, page, id);
      absorb({ id, fileId: id, rel }, text, writePage(resolveInside(root, rel), text, { expectHash: null }));
      return { status: 201, page: getPage(id) };
    },

    // RW5: the write's compare-and-swap is against the file on disk; a file that differs from what
    // the store last served is a conflict even before the write, so a missed event never lets a
    // patch replace an outside edit.
    patch(id, body = {}) {
      ensureFresh();
      const entry = entryOf(id);
      const full = readFull(entry);
      if (full.hash !== entry.hash) {
        missed(entry, full);
        throw new ApiError(409, { code: "version_conflict", details: { version: pageOf(entry, full).contentVersion, content: full.content ?? [] } });
      }
      if (files.get(entry.rel)?.lossy) throw new ApiError(409, { error: "lossy_file" });
      if (!full.writable) throw new ApiError(409, { error: "os_read_only" });
      const page = pageOf(entry, full);
      if (body.content !== undefined) {
        if (!Array.isArray(body.content)) throw new ApiError(400, { error: "content_not_array" });
        if (body.baseVersion !== undefined && body.baseVersion !== page.contentVersion) {
          throw new ApiError(409, { code: "version_conflict", details: { version: page.contentVersion, content: page.content } });
        }
        page.content = body.content;
        page.contentVersion += 1;
      }
      for (const key of PAGE_FIELDS) if (body[key] !== undefined) page[key] = body[key];
      // Inside the try: an external page's id is written before its move (LF42) and can conflict.
      try {
        if (body.parentPageId !== undefined && body.parentPageId !== page.parentPageId) {
          if (body.parentPageId && (body.parentPageId === entry.id || isUnder(body.parentPageId, entry.id))) throw new ApiError(400, { error: "parent_cycle" });
          relocate(entry, folderFor(body.parentPageId), page.title);
        } else if (body.title !== undefined) relocate(entry, posix.dirname(entry.rel) === "." ? "" : posix.dirname(entry.rel), page.title);
        page.updatedAt = now();
        const moved = entries.get(entry.id) ?? entry;
        const text = fileTextOf(codec, page, moved.fileId);
        absorb(moved, text, writePage(resolveInside(root, moved.rel), text, { expectHash: moved.hash }));
      } catch (e) {
        if (!(e instanceof ConflictError)) throw e;
        reconcile();
        const current = getPage(id);
        throw new ApiError(409, { code: "version_conflict", details: { version: current.contentVersion, content: current.content } });
      }
      return { ok: true, updatedAt: page.updatedAt, version: page.contentVersion };
    },

    // F4: the OS trash, never a hidden folder: the owner restores from where they always do.
    async remove(id) {
      ensureFresh();
      const entry = entryOf(id);
      const deletedIds = [...entries.values()].filter((e) => e.id === entry.id || isUnder(e.id, entry.id)).map((e) => e.id);
      if (external) refuse(await external.trashRefusal(childDirOf(entry.rel)));
      const kids = resolveInside(root, childDirOf(entry.rel));
      await trash(resolveInside(root, entry.rel));
      if (existsSync(kids)) await trash(kids);
      reconcile();
      for (const gone of deletedIds) removed.delete(gone);
      return { ok: true, deletedIds };
    },

    // The owner's to_do blocks as the bridge's osionos_tasks rows, from the summaries (RW11).
    tasks() {
      ensureFresh();
      const rows = [];
      for (const entry of entries.values()) {
        const { todos } = files.get(entry.rel);
        const updatedAt = todos.length ? pageOf(entry).updatedAt : null;
        for (const t of todos) rows.push({ page_id: entry.id, block_id: t.block_id, workspace_id: workspaceId, content: t.content, checked: t.checked, due_at: t.due_at, updated_at: updatedAt });
      }
      return rows;
    },

    // The inline [[page:]] mentions as the bridge's osionos_page_links rows, from the summaries.
    // A folder read by another deriver (a database's rows) keeps no mentions.
    // The first `limit` of them: a caller that bounds its answer never builds the rest.
    links(limit = Infinity) {
      ensureFresh();
      const rows = [];
      for (const entry of entries.values()) {
        for (const target of files.get(entry.rel).links ?? []) {
          if (rows.length >= limit) return rows;
          rows.push({ source: entry.id, target });
        }
      }
      return rows;
    },

    search(q, limit = 12) {
      if (String(q ?? "").trim()) ensureFresh();
      return searchPages({ entries: entries.values(), readFull, pageOf }, q, limit);
    },
  };
}
