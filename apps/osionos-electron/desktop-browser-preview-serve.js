"use strict";
// The asap-preview:// answer (ADR 0112 LP1, LP2, LP4, LP5): one file from the token's folder, refused
// in LP4's order. Every refusal of a path is the same 404, so a page cannot probe what exists.
//
// Caveat: a page whose assets sit in a parent folder (../css) gets 404; hidden files inside the
// subtree are served but unreadable by the page (LP1).
// Caveat (LP23): an HTML preview is an opaque origin like file://, so a page that uses localStorage,
// fetches local JSON or loads module scripts breaks; it can still reach the public internet as any
// browser page can, and so tell its author it was opened.

const fs = require("node:fs");
const path = require("node:path");
const { Readable } = require("node:stream");

const MAX_BYTES = 512 * 1024 * 1024;
const SANDBOX = "sandbox allow-scripts allow-forms";
const ASSET_URL = /^asap-preview:\/\/(p[a-z2-7]{26})(\/[^?#]*)?(?:[?#].*)?$/su;
const RAW_REFUSED = /%2f|%5c|\\/iu;
const OPEN_FLAGS = fs.constants.O_RDONLY | (fs.constants.O_NONBLOCK || 0);

const TYPES = Object.freeze({
  ".html": "text/html", ".htm": "text/html", ".css": "text/css", ".js": "text/javascript",
  ".mjs": "text/javascript", ".json": "application/json", ".svg": "image/svg+xml", ".png": "image/png",
  ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".gif": "image/gif", ".webp": "image/webp",
  ".avif": "image/avif", ".ico": "image/x-icon", ".txt": "text/plain", ".pdf": "application/pdf",
  ".woff": "font/woff", ".woff2": "font/woff2", ".ttf": "font/ttf", ".otf": "font/otf",
  ".mp4": "video/mp4", ".webm": "video/webm", ".mp3": "audio/mpeg", ".wav": "audio/wav",
  ".ogg": "audio/ogg", ".xml": "application/xml", ".wasm": "application/wasm", ".map": "application/json",
});

const typeOf = (file) => TYPES[path.extname(file).toLowerCase()] || "application/octet-stream";

// LP2: a PDF must reach the built-in viewer, which a sandboxed (opaque) response cannot load;
// everything else, error answers included, is sandboxed to an opaque origin (LP1).
function headersFor(type, length) {
  const headers = { "content-type": type, "x-content-type-options": "nosniff", "cache-control": "no-store" };
  if (type !== "application/pdf") headers["content-security-policy"] = SANDBOX;
  if (length !== undefined) headers["content-length"] = String(length);
  return headers;
}

const refuse = (status) => new Response(status === 404 ? "Not found" : String(status), { status, headers: headersFor("text/plain") });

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

function createPreviewHandler({ folderOf, fsp = fs.promises }) {
  return async function servePreview(request) {
    if (request.method !== "GET" && request.method !== "HEAD") return refuse(405);
    const match = ASSET_URL.exec(String(request.url));
    const folder = match && folderOf(match[1]);
    if (!folder) return refuse(404);
    const segments = segmentsOf(match[2] || "");
    if (!segments) return refuse(404);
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
      return new Response(null, { status: 200, headers: headersFor(typeOf(real), size) });
    }
    const body = Readable.toWeb(handle.createReadStream());
    return new Response(body, { status: 200, headers: headersFor(typeOf(real), size) });
  };
}

module.exports = { createPreviewHandler, MAX_BYTES };
