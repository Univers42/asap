"use strict";
// The one type table (ADR 0113 BF5, BF8, BF22): `open` decides the viewer from it and the
// asap-preview:// answer takes its Content-Type and sandbox from it, so the two cannot disagree.
// A new kind is a row here, never a branch in serve.

const path = require("node:path");

const row = (kind, contentType, sandbox = true) => Object.freeze({ kind, contentType, sandbox });

// LP2: only a PDF leaves the LP1 sandbox, because the built-in viewer cannot load from an opaque origin.
const TYPES = Object.freeze({
  pdf: row("pdf", "application/pdf", false),
  html: row("html", "text/html"), htm: row("html", "text/html"), xhtml: row("html", "application/xhtml+xml"),
  svg: row("svg", "image/svg+xml"),
  png: row("image", "image/png"), jpg: row("image", "image/jpeg"), jpeg: row("image", "image/jpeg"),
  gif: row("image", "image/gif"), webp: row("image", "image/webp"),
  avif: row("asset", "image/avif"), ico: row("asset", "image/x-icon"),
  mp4: row("media", "video/mp4"), webm: row("media", "video/webm"), mp3: row("media", "audio/mpeg"),
  wav: row("media", "audio/wav"), ogg: row("media", "audio/ogg"),
  css: row("asset", "text/css"), js: row("asset", "text/javascript"), mjs: row("asset", "text/javascript"),
  json: row("asset", "application/json"), map: row("asset", "application/json"), txt: row("asset", "text/plain"),
  xml: row("asset", "application/xml"), wasm: row("asset", "application/wasm"),
  woff: row("asset", "font/woff"), woff2: row("asset", "font/woff2"), ttf: row("asset", "font/ttf"),
  otf: row("asset", "font/otf"),
});
const OTHER = row("other", "application/octet-stream");
const REFUSAL = row("refusal", "text/plain");

// BF8: media is listed but gated by BF14-BF19; assets are served only as an HTML page's subresources.
const BROWSER_KINDS = new Set(["pdf", "html", "svg", "image"]);

const extensionOf = (name) => path.extname(String(name)).slice(1).toLowerCase();
const typeOf = (name) => (Object.hasOwn(TYPES, extensionOf(name)) ? TYPES[extensionOf(name)] : OTHER);
const browserTypeOf = (name) => (BROWSER_KINDS.has(typeOf(name).kind) ? typeOf(name) : null);

const SNIFF_BYTES = 1024;
const startsWith = (bytes, signature) => bytes.length >= signature.length && signature.every((b, i) => bytes[i] === b);
const ascii = (text) => [...Buffer.from(text, "latin1")];
const isJpeg = (bytes) => startsWith(bytes, [0xff, 0xd8, 0xff]);
const IMAGE_SIGNATURES = Object.freeze({
  png: (bytes) => startsWith(bytes, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  jpg: isJpeg,
  jpeg: isJpeg,
  gif: (bytes) => startsWith(bytes, ascii("GIF87a")) || startsWith(bytes, ascii("GIF89a")),
  webp: (bytes) => startsWith(bytes, ascii("RIFF")) && bytes.length >= 12 && bytes.subarray(8, 12).toString("latin1") === "WEBP",
});

// BF6: the bytes may only confirm what the extension already chose, never pick a viewer of their own.
// Caveat: a magic-number check proves only the first bytes. A file with a valid PDF or image header and
// a broken or hostile body passes and reaches Chromium's viewer; an image with a valid body but a
// leading BOM or junk byte is refused (opens as text/hex). HTML and SVG are never sniffed: the
// extension decides and the LP1 sandbox carries the risk.
function sniffConfirms(name, bytes) {
  const type = browserTypeOf(name);
  if (!type) return false;
  const head = Buffer.from(bytes).subarray(0, SNIFF_BYTES);
  if (type.kind === "html" || type.kind === "svg") return true;
  if (type.kind === "pdf") return head.includes("%PDF-", 0, "latin1");
  const signature = IMAGE_SIGNATURES[extensionOf(name)];
  return Boolean(signature && signature(head));
}

const isFontName = (name) => typeOf(name).contentType.startsWith("font/");
const SFNT_VERSIONS = new Set([0x00010000, 0x4f54544f, 0x74727565]); // 1.0, "OTTO", "true"
const MAX_TABLES = 1024;
const isPrintableTag = (bytes, at) => bytes.subarray(at, at + 4).every((byte) => byte >= 0x20 && byte <= 0x7e);

function isSfnt(bytes) {
  if (bytes.length < 12 || !SFNT_VERSIONS.has(bytes.readUInt32BE(0))) return false;
  const tables = bytes.readUInt16BE(4);
  const directoryEnd = 12 + 16 * tables;
  if (tables < 1 || tables > MAX_TABLES || directoryEnd > bytes.length) return false;
  for (let at = 12; at < directoryEnd; at += 16) {
    if (!isPrintableTag(bytes, at) || bytes.readUInt32BE(at + 8) + bytes.readUInt32BE(at + 12) > bytes.length) return false;
  }
  return true;
}

// asap #245 FR8: asap-font serves a file only when its name has a font row and its bytes are a font's
// own header, so a request gate that failed open still hands out fonts, never notes or keys.
// Caveat: this proves the header and the sfnt table directory only. A font with a sound directory and a
// broken table passes here and is refused by Chromium's font sanitizer instead. A font whose header
// disagrees with its size (a truncated download) is refused and the text falls back. searchRange is not
// checked, because the sanitizer accepts a wrong one.
function isFontFile(name, bytes) {
  if (!isFontName(name)) return false;
  const data = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const signature = data.subarray(0, 4).toString("latin1");
  if (signature === "wOFF" || signature === "wOF2") return data.length >= 12 && data.readUInt32BE(8) === data.length;
  return isSfnt(data);
}

module.exports = { TYPES, OTHER, REFUSAL, BROWSER_KINDS, SNIFF_BYTES, typeOf, browserTypeOf, sniffConfirms, isFontName, isFontFile };
