"use strict";
// The asap-preview:// answer (ADR 0112 LP1, LP2, LP4, LP5): one file from the token's folder, refused
// in LP4's order. Every refusal of a path is the same 404, so a page cannot probe what exists.
//
// Caveat: a page whose assets sit in a parent folder (../css) gets 404; hidden files inside the
// subtree are served but unreadable by the page (LP1).
// Caveat (LP23): an HTML preview is an opaque origin like file://, so a page that uses localStorage,
// fetches local JSON or loads module scripts breaks; it can still reach the public internet as any
// browser page can, and so tell its author it was opened.
// Caveat (HL3): the scheme is registered without corsEnabled (HL1), so the page gets zero bytes from
// every CORS-mode load (fetch, XHR, module scripts, CSS and JSON modules, workers), even though such a
// request may still reach this handler. A font load is the one exception: the partition redirects it
// to asap-font://, answered by createFontHandler below (asap #245).

const fs = require("node:fs");
const path = require("node:path");
const { Readable } = require("node:stream");
const { typeOf, REFUSAL, isFontName, isFontFile } = require("./desktop-browser-types");

const MAX_BYTES = 512 * 1024 * 1024;
const SANDBOX = "sandbox allow-scripts allow-forms";
const urlOf = (scheme) => new RegExp(`^${scheme}:\\/\\/(p[a-z2-7]{26})(\\/[^?#]*)?(?:[?#].*)?$`, "su");
const ASSET_URL = urlOf("asap-preview");
const FONT_URL = urlOf("asap-font");
// FR6: a font past this is refused (the biggest CJK web fonts are about 20 MiB).
const FONT_MAX_BYTES = 32 * 1024 * 1024;
// FR10: the page is an opaque origin (LP1), so its font loads carry Origin: null.
const FONT_CORS = Object.freeze({ "access-control-allow-origin": "null" });
const RAW_REFUSED = /%2f|%5c|\\/iu;
const OPEN_FLAGS = fs.constants.O_RDONLY | (fs.constants.O_NONBLOCK || 0);

// BF5 BF23: the Content-Type and the LP1 sandbox come from the type table's row and nowhere else.
function headersFor(type, length) {
  const headers = { "content-type": type.contentType, "x-content-type-options": "nosniff", "cache-control": "no-store" };
  if (type.sandbox) headers["content-security-policy"] = SANDBOX;
  if (length !== undefined) headers["content-length"] = String(length);
  return headers;
}

const refuse = (status) => new Response(status === 404 ? "Not found" : String(status), { status, headers: headersFor(REFUSAL) });

// LP4 step 3: decode once, segment by segment; an encoded separator, a backslash, NUL or a dot-dot
// segment refuses the whole request rather than being normalised.
function segmentsOf(rawPath) {
  if (RAW_REFUSED.test(rawPath)) return null;
  const segments = [];
  for (const raw of rawPath.split("/")) {
    let segment;
    try { segment = decodeURIComponent(raw); } catch { return null; }
    if (segment.includes("\0") || segment === "..") return null;
    if (segment !== "" && segment !== ".") segments.push(segment);
  }
  return segments;
}

const inside = (root, target) => target === root || target.startsWith(root + path.sep);

async function resolveFile(fsp, folder, segments) {
  const root = await fsp.realpath(folder);
  const asked = path.resolve(root, ...segments);
  if (!inside(root, asked)) return null;
  const real = await fsp.realpath(asked);
  if (!inside(root, real)) return null;
  const found = await fsp.stat(real, { bigint: true });
  return found.isFile() ? { real, found } : null;
}

// LP4 step 5: the opened handle must be the file just checked (dev and inode), so a swap between
// realpath and open is refused; O_NONBLOCK keeps a FIFO swapped in from blocking the open.
async function openChecked(fsp, { real, found }) {
  const handle = await fsp.open(real, OPEN_FLAGS);
  try {
    const opened = await handle.stat({ bigint: true });
    if (!opened.isFile() || opened.dev !== found.dev || opened.ino !== found.ino) throw new Error("swapped");
    return { handle, size: opened.size };
  } catch (cause) {
    await handle.close();
    throw cause;
  }
}

const answer = (request, type, size, body, extra = null) =>
  new Response(request.method === "HEAD" ? null : body, { status: 200, headers: { ...headersFor(type, size), ...extra } });

// Hands out 1 MiB copies, so the token's one Buffer is never transferred or detached by a consumer
// and a second request (Chromium's PDF viewer re-asks) finds it whole.
// A machine asset's body also reports its end (closed or cancelled) and errors once its token dies.
const SLICE = 1 << 20;
function bodyOf(buffer, { done = () => {}, dead = () => false } = {}) {
  let at = 0;
  return new ReadableStream({
    pull(controller) {
      if (dead()) { done(); return controller.error(new Error("preview closed")); }
      if (at >= buffer.length) { done(); return controller.close(); }
      controller.enqueue(new Uint8Array(buffer.subarray(at, at + SLICE)));
      at += SLICE;
    },
    cancel: done,
  });
}

const once = (work) => { let ran = false; return () => { if (!ran) { ran = true; work(); } }; };

const isHidden = (segment) => segment.startsWith(".");

// BF32-BF36: a machine token reads each asset through its source once, then answers it from the
// token's cache. The source owns every path and type check; any failure it reports is the same 404.
// A font (FR9) spends the same read budget and must also pass FR8.
async function serveMachine(request, entry, segments, font = false) {
  const machine = entry.machine;
  if (segments.length === 0 || segments.some(isHidden)) return refuse(404);
  const key = segments.join("/");
  let item = machine.cached(key);
  if (!item) {
    if (!machine.spend()) return refuse(429);
    const got = await entry.source.fetch(segments, machine).catch(() => null);
    item = got?.item;
    if (!item) return refuse(got?.status === 503 ? 503 : 404);
  }
  const done = once(() => machine.unpin(item));
  if (font && !isFontFile(key, item.buffer)) { done(); return refuse(404); }
  if (request.method === "HEAD") done();
  return answer(request, item.type, item.buffer.length, bodyOf(item.buffer, { done, dead: machine.dead }), font ? FONT_CORS : null);
}

// BF24: a single-file token answers its one name and 404s every other path under it.
const allowed = (entry, segments) => entry.only == null || (segments.length === 1 && segments[0] === entry.only);

async function serveFile(request, fsp, folder, segments) {
  let opened;
  try {
    const file = await resolveFile(fsp, folder, segments);
    if (!file) return refuse(404);
    opened = await openChecked(fsp, file);
    opened.real = file.real;
  } catch {
    return refuse(404);
  }
  const { handle, size, real } = opened;
  if (size > BigInt(MAX_BYTES) || request.method === "HEAD") {
    await handle.close();
    if (size > BigInt(MAX_BYTES)) return refuse(413);
    return answer(request, typeOf(real), size, null);
  }
  return answer(request, typeOf(real), size, Readable.toWeb(handle.createReadStream()));
}

/** entryOf(token) → {folder, only, buffer, pending} | null; folderOf alone serves folder tokens. */
function createPreviewHandler({ folderOf, entryOf, fsp = fs.promises }) {
  const lookup = entryOf || ((token) => { const folder = folderOf(token); return folder ? { folder } : null; });
  return async function servePreview(request) {
    if (request.method !== "GET" && request.method !== "HEAD") return refuse(405);
    const match = ASSET_URL.exec(String(request.url));
    const entry = match && lookup(match[1]);
    if (!entry || entry.pending) return refuse(404);
    const segments = segmentsOf(match[2] || "");
    if (!segments || !allowed(entry, segments)) return refuse(404);
    // BF13-cap4: a machine file is served from the one Buffer its token holds, never re-read.
    if (entry.source) return serveMachine(request, entry, segments);
    if (entry.buffer) return answer(request, typeOf(entry.only), entry.buffer.length, bodyOf(entry.buffer));
    if (!entry.folder) return refuse(404);
    return serveFile(request, fsp, entry.folder, segments);
  };
}

// FR7: the LP4 resolve and the dev/inode-checked open, then the whole file, or null past the cap or
// when the file shrank under the read.
async function readFont(fsp, folder, segments) {
  let opened;
  try {
    const file = await resolveFile(fsp, folder, segments);
    if (!file) return null;
    opened = await openChecked(fsp, file);
  } catch {
    return null;
  }
  try {
    if (opened.size > BigInt(FONT_MAX_BYTES)) return null;
    const buffer = Buffer.alloc(Number(opened.size));
    for (let at = 0; at < buffer.length;) {
      const { bytesRead } = await opened.handle.read(buffer, at, buffer.length - at, at);
      if (bytesRead === 0) return null;
      at += bytesRead;
    }
    return buffer;
  } catch {
    return null;
  } finally {
    await opened.handle.close().catch(() => {});
  }
}

/** asap-font://<token>/<path> (asap #245 FR6): one font of a folder or machine token, for the font
 *  loader alone (the partition cancels every other load of the scheme). Every refusal is the same 404;
 *  a machine's 429 and 503 stay as BF35 has them. */
function createFontHandler({ entryOf, fsp = fs.promises }) {
  return async function serveFont(request) {
    if (request.method !== "GET" && request.method !== "HEAD") return refuse(405);
    const match = FONT_URL.exec(String(request.url));
    const entry = match && entryOf(match[1]);
    if (!entry || entry.pending || entry.buffer) return refuse(404);
    const segments = segmentsOf(match[2] || "");
    if (!segments || segments.length === 0 || segments.some(isHidden) || !allowed(entry, segments)) return refuse(404);
    const name = segments[segments.length - 1];
    if (!isFontName(name)) return refuse(404);
    if (entry.source) return serveMachine(request, entry, segments, true);
    const buffer = entry.folder ? await readFont(fsp, entry.folder, segments) : null;
    if (!buffer || !isFontFile(name, buffer)) return refuse(404);
    return answer(request, typeOf(name), buffer.length, bodyOf(buffer), FONT_CORS);
  };
}

/** The two answers a web-tab partition gives (LP7): its pages and their fonts. */
const previewServers = ({ entryOf }) => ({ serve: createPreviewHandler({ entryOf }), serveFont: createFontHandler({ entryOf }) });

// HL11: the file a page's menu acts on, from the tab's own top URL through the same LP4 checks the
// handler serves by; a machine or buffer token names it without a path (HL13 reads it the machine way).
async function pageFileOf(url, entryOf, fsp = fs.promises) {
  const match = ASSET_URL.exec(String(url));
  const entry = match && entryOf(match[1]);
  const segments = entry && segmentsOf(match[2] || "");
  if (!segments || segments.length === 0 || !allowed(entry, segments)) return null;
  const rel = segments.join("/");
  if (entry.source) return segments.some((segment) => segment.startsWith(".")) ? null : { rel, real: null, buffer: null, machine: true };
  if (entry.buffer) return { rel, real: null, buffer: entry.buffer, machine: true };
  const file = entry.folder ? await resolveFile(fsp, entry.folder, segments).catch(() => null) : null;
  return file ? { rel, real: file.real, buffer: null, machine: false } : null;
}

module.exports = { createPreviewHandler, createFontHandler, previewServers, resolveFile, openChecked, segmentsOf, pageFileOf, MAX_BYTES, FONT_MAX_BYTES };
