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
// every CORS-mode load (@font-face fonts, fetch, XHR, module scripts, CSS and JSON modules, workers),
// even though such a request may still reach this handler. Text falls back to system fonts; a
// return of fonts needs a new ruling.

const fs = require("node:fs");
const path = require("node:path");
const { Readable } = require("node:stream");
const { typeOf, REFUSAL } = require("./desktop-browser-types");

const MAX_BYTES = 512 * 1024 * 1024;
const SANDBOX = "sandbox allow-scripts allow-forms";
const ASSET_URL = /^asap-preview:\/\/(p[a-z2-7]{26})(\/[^?#]*)?(?:[?#].*)?$/su;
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

const answer = (request, type, size, body) =>
  new Response(request.method === "HEAD" ? null : body, { status: 200, headers: headersFor(type, size) });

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

// BF32-BF36: a machine token reads each asset through its source once, then answers it from the
// token's cache. The source owns every path and type check; any failure it reports is the same 404.
async function serveMachine(request, entry, segments) {
  const machine = entry.machine;
  if (segments.length === 0 || segments.some((segment) => segment.startsWith("."))) return refuse(404);
  const key = segments.join("/");
  let item = machine.cached(key);
  if (!item) {
    if (!machine.spend()) return refuse(429);
    const got = await entry.source.fetch(segments, machine).catch(() => null);
    item = got?.item;
    if (!item) return refuse(got?.status === 503 ? 503 : 404);
  }
  const done = once(() => machine.unpin(item));
  if (request.method === "HEAD") done();
  return answer(request, item.type, item.buffer.length, bodyOf(item.buffer, { done, dead: machine.dead }));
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

module.exports = { createPreviewHandler, resolveFile, openChecked, pageFileOf, MAX_BYTES };
