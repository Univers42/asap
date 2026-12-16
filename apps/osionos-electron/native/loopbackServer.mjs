// The live server for one local folder (ADR 0122, ruling html-live-preview HL19-HL34, asap #244): a
// real http://127.0.0.1 origin for pages that need fetch, ES modules or the browser's own devtools, which the
// sandboxed preview cannot give. It answers its own path token only, to same-origin or typed loads only,
// never a hidden, private or key-named path, and stops on Stop, at quit, after 15 min idle or with its root.
// Caveat: the idle clock counts requests, not viewers: a page that polls keeps its server alive; Stop and
// quit still end it. Caveat (HL32): no Range support, so seeking in served media restarts from byte 0.
// Caveat: the key-name rule is a list (SSH private key names, *.pem, *.key, *.p12, *.pfx); a secret under
// another name inside the folder is served, which is why HL28 refuses broad roots and HL29 asks first.
import http from "node:http";
import fsp from "node:fs/promises";
import path from "node:path";
import { pipeline } from "node:stream";
import types from "../desktop-browser-types.js";
import serve from "../desktop-browser-preview-serve.js";
import preview from "../desktop-browser-preview.js";
import { touchesPrivate } from "./hostFsOpen.mjs";

const { typeOf, REFUSAL } = types;
const { resolveFile, openChecked, segmentsOf } = serve;
const { newToken } = preview;

export const MAX_SERVERS = 4;
export const IDLE_MS = 15 * 60_000;
export const LOG_LIMIT = 100;
const SHOWN_PATH = 256;
const KEY_NAME = /^id_(?:rsa|dsa|ecdsa|ed25519)(?:_sk)?$|\.(?:pem|key|p12|pfx)$/iu;
// HL24: every answer carries these; none carries ACAO.
const FIXED = Object.freeze({ "cross-origin-resource-policy": "same-origin", "referrer-policy": "no-referrer", "x-content-type-options": "nosniff", "cache-control": "no-store" });
// HL24: other localhost ports are same-site, so only same-origin and a typed or opened URL pass.
const SITES = new Set(["same-origin", "none"]);

const isThere = (folder) => fsp.stat(folder).then((found) => found.isDirectory(), () => false);
const isHidden = (segment) => segment.startsWith(".") || KEY_NAME.test(segment);
/** HL26: true when a path's segments name nothing the server may serve. */
export const refusedPath = (segments) => segments.some(isHidden) || touchesPrivate(segments.join("/"));

// HL27: a folder answers with its index.html, never a listing; a folder named without its slash is
// sent to it, so the page's relative links resolve inside the folder.
async function fileFor(root, segments, slashed) {
  if (segments.length > 0 && !slashed) {
    const file = await resolveFile(fsp, root, segments).catch(() => null);
    if (file) return { file };
  }
  const index = await resolveFile(fsp, root, [...segments, "index.html"]).catch(() => null);
  if (!index) return null;
  return slashed || segments.length === 0 ? { file: index } : { redirect: true };
}

/** One server's request handler; `state` is its live record. */
function handlerOf(state, onRequest) {
  const prefix = `/${state.token}/`;
  return async (req, res) => {
    const send = (status, headers = {}, logged = "(refused)") => {
      res.writeHead(status, { ...FIXED, "content-type": REFUSAL.contentType, ...headers });
      res.end(req.method === "HEAD" || status === 301 ? undefined : String(status));
      onRequest(state, logged, status);
    };
    // HL22 before anything else: a rebound name never learns more than this constant answer.
    const host = req.headers.host;
    if (host !== `127.0.0.1:${state.port}` && host !== `localhost:${state.port}`) return send(421);
    if (req.method !== "GET" && req.method !== "HEAD") return send(405, { allow: "GET, HEAD" });
    const site = req.headers["sec-fetch-site"];
    if (site !== undefined && !SITES.has(site)) return send(403);
    const pathname = String(req.url).split(/[?#]/u)[0];
    // HL23: a missing or wrong token is a 404 before any filesystem access.
    if (pathname === prefix.slice(0, -1)) return send(301, { location: prefix }, "/");
    if (!pathname.startsWith(prefix)) return send(404);
    state.touch();
    const rest = pathname.slice(prefix.length);
    const shown = `/${rest}`.slice(0, SHOWN_PATH);
    const segments = segmentsOf(rest);
    if (!segments || refusedPath(segments)) return send(404, {}, shown);
    // HL30: a root that is gone (unmounted, moved, deleted) ends its server.
    if (!(await isThere(state.root))) { send(404, {}, shown); return state.end(); }
    const found = await fileFor(state.root, segments, rest === "" || rest.endsWith("/"));
    if (found?.redirect) return send(301, { location: `${pathname}/` }, shown);
    // HL26 on the realpath too: a link inside the folder to its own .env is refused like the name.
    if (!found || refusedPath(path.relative(state.root, found.file.real).split(path.sep))) return send(404, {}, shown);
    let opened;
    try {
      opened = await openChecked(fsp, found.file);
    } catch {
      return send(404, {}, shown);
    }
    // HL31: the first answer of each start clears what an earlier server on this port left.
    const clear = state.cleared ? {} : { "clear-site-data": '"storage", "cache"' };
    state.cleared = true;
    res.writeHead(200, { ...FIXED, ...clear, "content-type": typeOf(found.file.real).contentType, "content-length": String(opened.size) });
    onRequest(state, shown, 200);
    if (req.method === "HEAD") {
      res.end();
      return void opened.handle.close().catch(() => {});
    }
    // pipeline closes the fd when the client goes away, even before the first byte.
    return void pipeline(opened.handle.createReadStream(), res, () => {});
  };
}

// Whatever a request makes throw (a header value node refuses, a read error) ends that one answer;
// it never reaches main as an unhandled rejection.
function guarded(handle) {
  return (req, res) => handle(req, res).catch(() => {
    if (res.headersSent) return void res.destroy();
    res.writeHead(500, { ...FIXED, "content-type": REFUSAL.contentType });
    res.end("500");
  });
}

/**
 * The live servers main runs. `onChange()` is called after a start, a stop and each request, so the
 * Run panel can show the URL and the log (HL34). Answers { start, stop, stopRoot, stopAll, list }.
 */
export function createLoopbackServers({ timers = globalThis, now = Date.now, idleMs = IDLE_MS, max = MAX_SERVERS, onChange = () => {}, token = newToken } = {}) {
  const servers = new Map();
  let nextId = 1;
  let starting = 0;

  const logged = (state, shown, status) => {
    state.log.push({ at: now(), path: shown, status });
    if (state.log.length > LOG_LIMIT) state.log.shift();
    onChange();
  };

  function stop(id) {
    const state = servers.get(id);
    if (!state) return false;
    servers.delete(id);
    timers.clearTimeout(state.idle);
    state.server.close();
    state.server.closeAllConnections();
    onChange();
    return true;
  }

  /** `root` is a realpath main checked; `rootId` is the frame's name for its root. */
  async function start({ root, name, rootId }) {
    if (servers.size + starting >= max) return { refused: "limit" };
    starting += 1;
    try {
      return await listenFor({ root: await fsp.realpath(root), name, rootId });
    } finally {
      starting -= 1;
    }
  }

  async function listenFor({ root, name, rootId }) {
    const state = { id: nextId++, token: token(), root, name, rootId, started: now(), log: [], cleared: false, idle: null, port: 0 };
    state.end = () => void stop(state.id);
    state.touch = () => {
      if (!servers.has(state.id)) return;
      timers.clearTimeout(state.idle);
      state.idle = timers.setTimeout(() => stop(state.id), idleMs);
      state.idle.unref?.();
    };
    // HL22 answers a request with no Host itself (421), so node's own 400 for it is turned off.
    // HL32: bounded headers, requests and connections.
    const server = http.createServer({ requireHostHeader: false, headersTimeout: 10_000, requestTimeout: 30_000 }, guarded(handlerOf(state, logged)));
    server.maxConnections = 64;
    await new Promise((resolve, reject) => { server.once("error", reject); server.listen(0, "127.0.0.1", resolve); });
    const address = server.address();
    // HL21: loopback only, whatever the platform's default for a bare listen.
    if (address?.address !== "127.0.0.1") { server.close(); throw new Error("the live server did not bind 127.0.0.1"); }
    Object.assign(state, { server, port: address.port });
    servers.set(state.id, state);
    state.touch();
    onChange();
    return { id: state.id, url: urlOf(state) };
  }

  const urlOf = (state) => `http://127.0.0.1:${state.port}/${state.token}/`;
  const list = () => [...servers.values()].map((state) => ({ id: state.id, name: state.name, rootId: state.rootId, url: urlOf(state), started: state.started, log: state.log.slice() }));
  const stopRoot = (rootId) => { for (const state of [...servers.values()]) if (state.rootId === rootId) stop(state.id); };
  const stopAll = () => { for (const id of [...servers.keys()]) stop(id); };

  return { start, stop, stopRoot, stopAll, list };
}
