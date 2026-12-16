"use strict";
// Which answers carry the address they came from (ruling apps-os AO33-1, asap#286). The app's
// network rule reads details.ip in onHeadersReceived; Electron's types do not promise it there.
// This asks real Chromium, per kind of request, and prints one line each.
//   xvfb-run -a node_modules/.bin/electron --no-sandbox --user-data-dir=<empty dir> test/smoke/response-address-survey.cjs
// Asks nothing outside 127.0.0.1. Exits 0 when every kind was seen; the table is the result.

const http = require("node:http");
const crypto = require("node:crypto");
const { app, session, BrowserWindow } = require("electron");

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const WORKER = `
self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (event) => event.waitUntil((async () => { await self.registration.navigationPreload.enable(); await self.clients.claim(); })()));
self.addEventListener("fetch", (event) => {
  const url = new URL(event.request.url);
  if (event.request.mode === "navigate") event.respondWith((async () => (await event.preloadResponse) || fetch(event.request))());
  else if (url.pathname === "/from-worker") event.respondWith(fetch("/worker-asks"));
});`;
const PAGE = `<!doctype html><meta charset="utf-8"><title>survey</title><iframe src="/frame"></iframe><script>
(async () => {
  await fetch("/xhr");
  await fetch("/cached"); await fetch("/cached");
  await new Promise((done) => { const ws = new WebSocket("ws://" + location.host + "/socket"); ws.onopen = ws.onerror = done; });
  if (!navigator.serviceWorker.controller) { await navigator.serviceWorker.register("/sw.js"); await navigator.serviceWorker.ready; }
  await fetch("/from-worker").catch(() => {});
  await fetch("/done");
})();
</script>`;

app.whenReady().then(async () => {
  const server = http.createServer((request, response) => {
    const path = request.url.split("?")[0];
    if (path === "/") return response.writeHead(200, { "Content-Type": "text/html" }).end(PAGE);
    if (path === "/sw.js") return response.writeHead(200, { "Content-Type": "text/javascript" }).end(WORKER);
    if (path === "/cached") return response.writeHead(200, { "Cache-Control": "max-age=600" }).end("kept");
    return response.end("ok");
  });
  server.on("upgrade", (request, socket) => {
    const accept = crypto.createHash("sha1").update(`${request.headers["sec-websocket-key"]}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest("base64");
    socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const origin = `http://127.0.0.1:${server.address().port}`;

  const ses = session.fromPartition("persist:address-survey");
  const seen = [];
  ses.webRequest.onHeadersReceived((details, callback) => {
    seen.push({ path: new URL(details.url).pathname, type: details.resourceType, ip: details.ip, fromCache: details.fromCache, contents: Boolean(details.webContents), frame: Boolean(details.frame), code: details.statusCode });
    callback({});
  });
  const win = new BrowserWindow({ show: false, webPreferences: { session: ses } });
  const done = () => seen.some((row) => row.path === "/done");
  await win.loadURL(`${origin}/`);
  for (let i = 0; i < 100 && !done(); i += 1) await wait(50);
  const firstLoad = seen.splice(0).filter((row) => row.path === "/cached");
  console.log(`first load, the cached address: ${firstLoad.map((row) => `fromCache=${row.fromCache} ip=${row.ip ?? "none"}`).join("; ") || "none"}`);
  // Second load: the worker controls the page, so the navigation goes through its preload.
  await win.loadURL(`${origin}/`);
  for (let i = 0; i < 100 && !done(); i += 1) await wait(50);

  const kinds = [
    ["page load under a worker (navigation preload)", (row) => row.path === "/" && row.type === "mainFrame"],
    ["frame", (row) => row.path === "/frame"],
    ["fetch", (row) => row.path === "/xhr"],
    ["fetch the disk cache may answer", (row) => row.path === "/cached"],
    ["socket handshake", (row) => row.path === "/socket"],
    ["a worker's own fetch", (row) => row.path === "/worker-asks"],
  ];
  let missing = 0;
  for (const [name, match] of kinds) {
    const row = seen.find(match);
    if (!row) { missing += 1; console.log(`NOT SEEN ${name}`); continue; }
    console.log(`${row.ip ? "ADDRESS" : "NO ADDRESS"} ${name} — type=${row.type} ip=${row.ip ?? "none"} fromCache=${row.fromCache} webContents=${row.contents} frame=${row.frame} status=${row.code}`);
  }
  const cached = seen.filter((row) => row.path === "/cached");
  console.log(`the cached address was asked ${cached.length} time(s) on the second load: ${cached.map((row) => `fromCache=${row.fromCache} ip=${row.ip ?? "none"}`).join("; ") || "no answer reached the filter"}`);
  console.log(`electron ${process.versions.electron}, chrome ${process.versions.chrome}`);
  app.exit(missing === 0 ? 0 : 1);
}).catch((e) => { console.error("survey crashed:", e); app.exit(1); });
