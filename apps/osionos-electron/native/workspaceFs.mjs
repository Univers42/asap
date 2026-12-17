// The workspace folder is ASAP Local's only store (groot ADR 0092), so every rule that keeps
// it safe on Linux, macOS and Windows lives here and nowhere else: portable names, paths that
// cannot leave the folder (F5), durable atomic writes (F1) that refuse to overwrite an outside
// edit (F2), and a scan that keeps every file sharing a page id (F3).
import { createHash } from "node:crypto";
import { accessSync, constants, lstatSync, statSync, openSync, fchmodSync, fsyncSync, closeSync, writeFileSync, renameSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { dirname, join, relative, resolve, sep, isAbsolute } from "node:path";
import { rename } from "node:fs/promises";

const RESERVED = /^(con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³])(\..*)?$/i;
const MAX_NAME = 120;
const CACHE_DIR = ".asap";

// A title as a file name every OS accepts: NFC, no Windows-forbidden characters, no trailing
// dot or space, no reserved device name. The title itself stays in the file; this is a label.
export function portableName(title) {
  let name = String(title ?? "").normalize("NFC")
    .replace(/[<>:"/\\|?*\u0000-\u001f\u007f]/g, "-")
    .replace(/[. ]+$/, "").replace(/^[. ]+/, "").trim();
  name = [...name].slice(0, MAX_NAME).join("").replace(/[. ]+$/, "");
  if (!name) name = "Untitled";
  if (RESERVED.test(name)) name = `${name}-`;
  return name;
}

const foldKey = (name) => name.normalize("NFC").toLowerCase();

// A name unique among `siblings` ignoring case and Unicode form, as APFS and NTFS compare them.
export function uniqueName(base, ext, siblings) {
  const taken = new Set([...siblings].map(foldKey));
  for (let n = 1; ; n++) {
    const candidate = n === 1 ? `${base}${ext}` : `${base} ${n}${ext}`;
    if (!taken.has(foldKey(candidate))) return candidate;
  }
}

// rel resolved inside root, refusing `..`, absolute paths and any symlink on the way (F5):
// a link to ~/.ssh in a synced folder must never become a write target.
export function resolveInside(root, rel) {
  if (typeof rel !== "string" || rel === "" || isAbsolute(rel) || rel.includes("\0")) throw new Error(`not a workspace path: ${rel}`);
  const base = resolve(root);
  const target = resolve(base, rel);
  const inside = relative(base, target);
  if (inside === "" || inside.startsWith("..") || isAbsolute(inside)) throw new Error(`path leaves the workspace: ${rel}`);
  let walk = base;
  for (const part of inside.split(sep)) {
    walk = join(walk, part);
    let st;
    try { st = lstatSync(walk); } catch (e) { if (e.code === "ENOENT") break; throw e; }
    if (st.isSymbolicLink()) throw new Error(`path goes through a link: ${rel}`);
  }
  return target;
}

export const hashOf = (text) => createHash("sha256").update(text, "utf8").digest("hex");

// A synced folder is untrusted (ADR 0092 F13): a page file is read whole into the main
// process, so an oversized one is refused instead of exhausting memory, and the folder walks
// stop at MAX_DEPTH levels.
// Caveat: the size is read before the file; one that grows past the cap between the stat and
// the read is still read whole, once.
export const MAX_PAGE_BYTES = 16 * 1024 * 1024;
export const MAX_DEPTH = 64;
const warnedTooLarge = new Set();

// Lenient read: a BOM and CRLF from a Windows editor are not a change.
export function readPage(abs) {
  const { size } = statSync(abs);
  if (size > MAX_PAGE_BYTES) throw Object.assign(new Error(`${abs} is ${size} bytes; pages over ${MAX_PAGE_BYTES} bytes are not opened`), { code: "EPAGETOOBIG" });
  const text = readFileSync(abs, "utf8").replace(/^﻿/, "").replace(/\r\n?/g, "\n");
  return { text, hash: hashOf(text) };
}

export class ConflictError extends Error {
  constructor(abs) { super(`changed outside ASAP since it was read: ${abs}`); this.code = "ECONFLICT"; }
}

// Windows refuses to rename over a file another handle holds open (a reader, the indexer, an
// antivirus scan) with EPERM, EACCES or EBUSY; it works once that handle closes. Seen on a board
// save in the Windows release run on 205ad6484 (2026-12-17).
// Caveat: 9 retries 20–180 ms apart (~0.9 s in all); a handle held longer still fails the write
// with the same error, and an EPERM that is a real refusal is reported ~0.9 s late on Windows.
const RETRYABLE = new Set(["EBUSY", "EPERM", "EACCES"]);
const retriesRename = (error, attempt) => process.platform === "win32" && RETRYABLE.has(error.code) && attempt < 9;
const renamePause = (attempt) => 20 * (attempt + 1);
function renameWithRetry(from, to) {
  for (let attempt = 0; ; attempt++) {
    try { renameSync(from, to); return; } catch (e) {
      if (!retriesRename(e, attempt)) throw e;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, renamePause(attempt));
    }
  }
}
export async function renameRetrying(from, to) {
  for (let attempt = 0; ; attempt++) {
    try { await rename(from, to); return; } catch (e) {
      if (!retriesRename(e, attempt)) throw e;
      await new Promise((resolve) => setTimeout(resolve, renamePause(attempt)));
    }
  }
}

function fsyncPath(abs, flags) {
  const fd = openSync(abs, flags);
  try { fsyncSync(fd); } finally { closeSync(fd); }
}

// Durable atomic write (F1): temp file in the same folder, flushed, renamed over the target,
// then the folder flushed so the rename survives a power cut (POSIX; Windows cannot open a
// directory). expectHash (F2): the hash the caller read; null means "must not exist yet".
// mode: the file's mode whatever it was before (ASAP's own lists, asap #265); else an existing file keeps its own.
// Caveat: the check and the rename are two steps, so an outside write landing in between
// (microseconds) is overwritten; the watcher's next reconcile still sees the final content.
export function writePage(abs, text, { expectHash, mode: forced } = {}) {
  const clean = String(text).replace(/\r\n?/g, "\n");
  if (expectHash !== undefined) {
    let current = null;
    try { current = readPage(abs).hash; } catch (e) { if (e.code !== "ENOENT") throw e; }
    if (current !== expectHash) throw new ConflictError(abs);
  }
  // Temp-then-rename only needs folder write permission, so enforce the target file's own write permission first.
  // Caveat: chmod between access and rename is missed. Root passes W_OK except on
  // read-only filesystems or immutable files.
  let mode;
  try {
    accessSync(abs, constants.W_OK);
    mode = statSync(abs).mode & 0o7777;
  } catch (e) { if (e.code !== "ENOENT") throw e; }
  if (forced !== undefined) mode = forced;
  const tmp = join(dirname(abs), `.${process.pid}.${Date.now()}.asap-tmp`);
  const fd = openSync(tmp, "wx", mode);
  try {
    try {
      writeFileSync(fd, clean);
      if (mode !== undefined) fchmodSync(fd, mode);
      fsyncSync(fd);
    } finally { closeSync(fd); }
    renameWithRetry(tmp, abs);
  } catch (e) {
    rmSync(tmp, { force: true });
    throw e;
  }
  if (process.platform !== "win32") fsyncPath(dirname(abs), "r");
  return hashOf(clean);
}

// The page id from `id: "<json>"` in the front matter (the app's format: one `key: JSON`
// line per key, `features/page-file/model/frontMatter.ts`), or null.
export function pageIdOf(text) {
  if (!text.startsWith("---\n")) return null;
  const end = text.indexOf("\n---", 3);
  if (end === -1) return null;
  const line = text.slice(4, end + 1).split("\n").find((l) => l.startsWith("id: "));
  try {
    const id = line && JSON.parse(line.slice(4));
    return typeof id === "string" && id ? id : null;
  } catch { return null; }
}

// A file's identity on disk for the incremental scan (ruling asap-local-rows RW2): any write,
// rename-over, restored mtime or reused inode changes at least one of these fields.
// Caveat: a filesystem that keeps no ctime and a 2 s mtime (FAT, exFAT, some network shares) can
// hide a same-size edit made within the racy window; such a file is re-read on every pass until
// its mtime is RACY_NS old, and an edit that also restores size and mtime is missed until the
// file changes again or the app restarts.
const RACY_NS = 2_000_000_000n;
const keyOf = (st) => `${st.dev}:${st.ino}:${st.size}:${st.mtimeNs}:${st.ctimeNs}`;

export const isPageEntry = (entry) => entry.isFile() && entry.name.toLowerCase().endsWith(".omd");

export class TooLargeError extends Error {
  constructor(cap, counts) {
    super(`more than ${cap.entries} entries or ${cap.pages} pages: counted ${counts.entries} entries, ${counts.pages} pages before stopping`);
    this.code = "ETOOLARGE";
    this.counts = { ...counts };
  }
}

// One call per name visited; throws as soon as either count passes its cap.
// Caveat: counting stops at the first name past a cap, so the counts reported are a floor
// ("more than"), never the folder's real size.
export function capCounter(cap) {
  const counts = { entries: 0, pages: 0 };
  return (isPage) => {
    counts.entries += 1;
    if (isPage) counts.pages += 1;
    if (counts.entries > cap.entries || counts.pages > cap.pages) throw new TooLargeError(cap, counts);
  };
}

// Every .omd under root (no dot-folders, no links followed). A page id found in several files
// keeps them all (F3): a copied file or a sync "conflicted copy" is shown, never merged away.
// reuse(rel, key) returns the record a previous pass kept for an unchanged file, so only new or
// changed files are read; derive(text) adds what the caller keeps of a file it did read. A file
// modified within RACY_NS of the pass start gets key null, so the next pass reads it again.
// cap {entries, pages} (ADR 0100 LF41) counts every name the walk visits and every .omd among
// them, and throws TooLargeError past either; no cap walks everything, as before.
export function scanWorkspace(root, { reuse = () => null, derive = () => ({}), cap = null } = {}) {
  const count = cap ? capCounter(cap) : () => {};
  const byId = new Map();
  const withoutId = [];
  const files = new Map();
  const passStart = BigInt(Date.now()) * 1_000_000n;
  const fileOf = (abs, rel) => {
    let st;
    try { st = statSync(abs, { bigint: true }); } catch (e) { if (e.code === "ENOENT") return null; throw e; }
    const key = keyOf(st);
    const kept = reuse(rel, key);
    if (kept) return kept;
    let page;
    try { page = readPage(abs); } catch (e) {
      if (e.code === "ENOENT") return null;
      if (e.code !== "EPAGETOOBIG") throw e;
      if (!warnedTooLarge.has(abs)) { warnedTooLarge.add(abs); console.warn(`[files] skipped: ${e.message}`); }
      return null;
    }
    return { key: st.mtimeNs > passStart - RACY_NS ? null : key, hash: page.hash, id: pageIdOf(page.text),
      mtime: new Date(Number(st.mtimeMs)).toISOString(), ...derive(page.text, abs) };
  };
  const walk = (dir, depth = 0) => {
    if (depth > MAX_DEPTH) return;
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.name.startsWith(".") || entry.name === CACHE_DIR) continue;
      count(isPageEntry(entry));
      const abs = join(dir, entry.name);
      if (entry.isDirectory()) walk(abs, depth + 1);
      else if (isPageEntry(entry)) {
        const rel = relative(root, abs).split(sep).join("/");
        const file = fileOf(abs, rel);
        if (!file) continue;
        files.set(rel, file);
        if (!file.id) { withoutId.push(rel); continue; }
        if (!byId.has(file.id)) byId.set(file.id, []);
        byId.get(file.id).push({ rel, hash: file.hash });
      }
    }
  };
  walk(resolve(root));
  for (const list of byId.values()) list.sort((a, b) => (a.rel < b.rel ? -1 : a.rel > b.rel ? 1 : 0));
  return { byId, withoutId, files, duplicates: [...byId].filter(([, list]) => list.length > 1).map(([id]) => id) };
}

// Temp files a killed write left behind (F1 keeps the target whole, not the folder clean).
export function sweepTemps(root) {
  let removed = 0;
  const walk = (dir, depth = 0) => {
    if (depth > MAX_DEPTH) return;
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const abs = join(dir, entry.name);
      if (entry.isFile() && entry.name.endsWith(".asap-tmp")) { rmSync(abs, { force: true }); removed++; }
      else if (entry.isDirectory() && !entry.name.startsWith(".")) walk(abs, depth + 1);
    }
  };
  walk(resolve(root));
  return removed;
}
