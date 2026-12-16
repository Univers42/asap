"use strict";
// The app: protocol (ADR 0039, T4). It dispatches on the host first:
//   app://osionos  the app: renderer/, the /__baas/ relay, a missing file falls back to index.html
//                  (client routes), and /terminal/ is a 404, so the terminal never runs on the app's origin;
//   app://terminal VS Code's terminal page: renderer/terminal/ only, no relay, no fallback;
//   app://files    the files edition's folder view (ADR 0098): renderer/editor/ and POST /api/fs,
//                  only when main hands over a files API, else a 404 (LF5);
//   any other host a 404.
// The terminal is its own origin so Chromium gives it its own renderer process, off the app's thread.
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const { statSync } = require("node:fs");
const { baasResponseHeaders } = require("./desktop-guards");

// The page needs its own scripts and wasm, its styles, its fonts and images, and workers; it talks
// to the shell over a port it is handed, so it has no network source and frames nothing.
// topLevel (files edition, F14 T2/T5): the page is its own window, so nothing may frame it and it
// may fetch only its own origin: app://terminal serves static files alone, and VS Code's
// terminal loads its theme and nls JSON from there (connect-src 'none' broke it, files smoke 2026-12-09).
function terminalCsp({ topLevel = false } = {}) {
  return [
    "default-src 'self'",
    "script-src 'self' 'wasm-unsafe-eval'",
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob:",
    "font-src 'self' data:",
    "connect-src 'self'",
    "worker-src 'self' blob:",
    "frame-src 'none'",
    "object-src 'none'",
    "base-uri 'none'",
    topLevel ? "frame-ancestors 'none'" : "frame-ancestors app://osionos",
  ].join("; ");
}

// The folder view (LF6): the terminal's sandbox plus no forms; nothing on the network, framed only by the app.
function filesCsp() {
  return terminalCsp().replace("base-uri 'none'", "base-uri 'none'; form-action 'none'");
}

const NOT_FOUND = Object.freeze({ status: 404, policy: "terminal" });
const FILES_NOT_FOUND = Object.freeze({ status: 404, policy: "files" });

// The decoded path relative to root, or null when it cannot be decoded or leaves root.
function insideRoot(root, pathname) {
  let decoded;
  try { decoded = decodeURIComponent(pathname); } catch { return null; }
  const rel = path.relative(root, path.join(root, decoded));
  if (rel === "" || rel === ".." || rel.startsWith(".." + path.sep) || path.isAbsolute(rel)) return null;
  return rel;
}

// No index fallback: the view has one page, and a missing asset must not answer as HTML.
function resolveFilesRequest(u, rendererDir, isFile) {
  if (u.pathname === "/api/fs") return { filesApi: true };
  const root = path.join(rendererDir, "editor");
  const rel = insideRoot(root, u.pathname);
  if (rel === null || rel === "api" || rel.startsWith("api" + path.sep)) return FILES_NOT_FOUND;
  const file = path.join(root, rel);
  return isFile(file) ? { status: 200, file, policy: "files" } : FILES_NOT_FOUND;
}

function resolveAppRequest(url, { rendererDir, isFile, hasLocalApi = false, hasFilesHost = false }) {
  const u = new URL(url);
  if (u.host === "files") return hasFilesHost ? resolveFilesRequest(u, rendererDir, isFile) : NOT_FOUND;
  if (u.host === "terminal") {
    const root = path.join(rendererDir, "terminal");
    const rel = insideRoot(root, u.pathname);
    const file = rel === null ? null : path.join(root, rel);
    return file && isFile(file) ? { status: 200, file, policy: "terminal" } : NOT_FOUND;
  }
  if (u.host !== "osionos") return NOT_FOUND;
  if (u.pathname.startsWith("/__baas/")) return { relay: true };
  if (hasLocalApi && (u.pathname === "/api" || u.pathname.startsWith("/api/"))) return { api: true };
  const index = { status: 200, file: path.join(rendererDir, "index.html"), policy: "renderer" };
  const rel = insideRoot(rendererDir, u.pathname);
  if (rel === null) return index;
  if (rel === "terminal" || rel.startsWith("terminal" + path.sep)) return NOT_FOUND;
  const file = path.join(rendererDir, rel);
  return isFile(file) ? { status: 200, file, policy: "renderer" } : index;
}

function isRegularFile(file) {
  try { return statSync(file).isFile(); } catch { return false; }
}

// Relay same-origin app://osionos/__baas/* to the plain-HTTP query-router from the main process
// (no renderer HTTPS-upgrade). Both directions are buffered and only the headers the router needs
// are forwarded, so the response cannot trip Chromium with a content-encoding/length mismatch
// (seen as net::ERR_UNEXPECTED). It never throws: a failure is a 502.
async function relayToBaas(net, baasTarget, request, url) {
  const target = baasTarget + url.pathname.slice("/__baas".length) + url.search;
  // The relay only ever talks to the configured BaaS: refuse anything that resolves elsewhere.
  try {
    if (new URL(target).origin !== new URL(baasTarget).origin) return new Response(JSON.stringify({ error: "baas proxy refused" }), { status: 400, headers: baasResponseHeaders("application/json") });
  } catch {
    return new Response(JSON.stringify({ error: "baas proxy refused" }), { status: 400, headers: baasResponseHeaders("application/json") });
  }
  const headers = new Headers();
  for (const name of ["content-type", "accept", "x-baas-api-key", "apikey", "authorization"]) {
    const value = request.headers.get(name); // NOSONAR S5144: target restricted to the configured local upstream
    if (value) headers.set(name, value);
  }
  const init = { method: request.method, headers };
  if (request.method !== "GET" && request.method !== "HEAD") init.body = await request.arrayBuffer();
  try {
    const upstream = await net.fetch(target, init); // NOSONAR: the renderer picks only the path and query, baasTarget fixes the origin; test/desktop-app-protocol.test.js proves it over 4096 hostile paths
    const body = await upstream.arrayBuffer();
    // WHY: upstream MIME/headers are never trusted; baasResponseHeaders forces octet-stream + sandbox.
    return new Response(body, { status: upstream.status, statusText: upstream.statusText, headers: baasResponseHeaders(upstream.headers.get("content-type")) });
  } catch (error) {
    return new Response(JSON.stringify({ error: "baas proxy failed", detail: String(error) }), { status: 502, headers: baasResponseHeaders("application/json") });
  }
}

// WHY: the app's files carry its CSP under the edition's header (enforced in FULL and NATIVE, Report-Only in
// LOCAL, whose C15 smoke is pending). The terminal's policy is always enforced: it is
// narrower than the app's, and frame-ancestors has no effect in Report-Only.
// localApi(request): the files-only Local edition's API (groot ADR 0092), answered in-process on
// the app's own origin: there is no port for another process or a browser tab to reach.
// Measured in Electron 44.8 (files smokes of 2026-12-09 and 2026-12-16): no request reaches
// this handler with an Origin, Sec-Fetch-* or Referer header, the app's own included, and no
// preflight is ever sent to it. So the app cannot be told from another origin here. What keeps
// another origin's page out is the scheme itself: FILES does not mark it CORS-enabled
// (appSchemePrivileges, desktop-guards.js), so Chromium refuses every cross-origin request in
// CORS mode inside the page that asks (CorsDisabledScheme). That is every PUT, PATCH and
// DELETE, every write with a JSON body, and every read of an answer. What still arrives from
// another origin is a no-cors request: a GET, or a POST with a form's content type, its answer
// unreadable to the sender. The JSON-only rule below is what stops that POST.
// The OPTIONS and Origin refusals stay for a runtime that sends them.
// Caveat: with corsEnabled on the scheme (FULL and LOCAL until Univers42/asap#287), a framed
// page of another origin sends any request and reads the answer; signed-in routes are then
// held by the bearer token alone. The DELETE pass and the picture exception below are safe
// only without that privilege (ruling embedded-brain-board CS2).
// A same-origin caller cannot be told apart from the app; that is the app itself.
// One write is not JSON: a board's picture, a PNG sent with PUT (ruling PG1-PG8). No page of
// another origin, form, image or beacon can send a PUT in no-cors mode, whatever its content
// type; and it is looked at only after the origin checks above it.
// Caveat: the slug pattern is a copy of the board contract's SLUG (the contract is bundled
// with the codec and loaded after this file); test/local-boards.test.js holds the two
// to the same slugs, and a contract that widens without it leaves new slugs with no picture.
const SAFE_METHODS = new Set(["GET", "HEAD"]);
const BOARD_PICTURE = /^\/api\/whiteboard\/v1\/boards\/[a-z0-9]{8,32}\/thumbnail$/;
const isBoardPicture = (request, type) => request.method === "PUT" && /^image\/png\s*(;|$)/i.test(type) && BOARD_PICTURE.test(new URL(request.url).pathname);
function refuseForeignWrite(request) {
  if (SAFE_METHODS.has(request.method)) return null;
  const json = { "content-type": "application/json" };
  const origin = request.headers.get("origin");
  if (request.method === "OPTIONS" || (origin !== null && origin !== "app://osionos")) return new Response('{"error":"forbidden_origin"}', { status: 403, headers: json });
  const type = String(request.headers.get("content-type") || "");
  if (request.method !== "DELETE" && !/^application\/json\b/i.test(type) && !isBoardPicture(request, type)) return new Response('{"error":"json_only"}', { status: 415, headers: json });
  return null;
}

// Who issued a request, as Chromium itself says it: request.initiatorOrigin. Measured in
// Electron 44.8 (2026-12-16, test/smoke/widget-frames-smoke.cjs): "app://osionos" for the app's
// own fetch; the framed page's own origin for a fetch, a form's POST, an image, a frame and a
// worker of a page of someone else's; absent for the load the browser starts itself. The page
// cannot set it, unlike the headers above, so the comment there holds for headers only. A page
// that is not ours is answered nothing by this scheme, whatever the edition's CORS privilege,
// and this is the only line that holds a framed page's workers: no request hook is offered what
// they ask of this scheme (ruling apps-os AO73).
// The app's own origins are the three hosts resolveAppRequest serves, and no other.
// Caveat: any other value is refused, an origin-less frame's included (taken to arrive as null
// or "null"; not measured). A page of the app's own that runs with no origin would be refused
// its own files; none does today. This handler is the only one on the app's own session
// (test/widget-frames.test.js pins it): a scheme served later where a framed page can reach it
// has to carry the same rule, because nothing else stops that page's workers.
const OWN_ORIGINS = new Set(["app://osionos", "app://files", "app://terminal"]);
function isForeignInitiator(request) {
  const origin = request.initiatorOrigin;
  return origin !== undefined && !OWN_ORIGINS.has(origin);
}

function createAppHandler({ net, rendererDir, baasTarget, rendererPolicy, rendererCspHeader, localApi = null, filesApi = null, terminalTopLevel = false }) {
  const policies = {
    files: ["content-security-policy", filesCsp()],
    renderer: [rendererCspHeader, rendererPolicy],
    terminal: ["content-security-policy", terminalCsp({ topLevel: terminalTopLevel })],
  };
  return async (request) => {
    if (isForeignInitiator(request)) return new Response("Forbidden", { status: 403, headers: { "content-type": "text/plain" } });
    const url = new URL(request.url);
    const resolved = resolveAppRequest(request.url, { rendererDir, isFile: isRegularFile, hasLocalApi: Boolean(localApi), hasFilesHost: Boolean(filesApi) });
    if (resolved.filesApi) return filesApi(request);
    if (resolved.relay) return relayToBaas(net, baasTarget, request, url);
    if (resolved.api) {
      const refusal = refuseForeignWrite(request);
      return refusal || localApi(request);
    }
    const [cspName, cspValue] = policies[resolved.policy];
    if (resolved.status === 404) return new Response("Not found", { status: 404, headers: { "content-type": "text/plain", [cspName]: cspValue } });
    const res = await net.fetch(pathToFileURL(resolved.file).toString());
    const headers = new Headers(res.headers);
    headers.set(cspName, cspValue);
    return new Response(res.body, { status: res.status, statusText: res.statusText, headers });
  };
}

module.exports = { resolveAppRequest, terminalCsp, filesCsp, createAppHandler, isForeignInitiator, BOARD_PICTURE };
