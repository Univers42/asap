"use strict";
// An app's views against real Chromium sessions, views and local servers (ruling apps-os AO12,
// AO24, AO28, AO30-AO33, AO39). The unit tests use fake sessions; this is the proof that the
// fakes tell the truth about the debugger, the capture, the request filter and the folder names.
//   xvfb-run -a node_modules/.bin/electron --no-sandbox --user-data-dir=<empty dir> test/smoke/app-views-smoke.cjs
// Asks nothing outside 127.0.0.1, exits 0 when every line is PASS.
// Needs native/.generated/omdCodec.mjs (node native/build-codec.mjs).

const fs = require("node:fs");
const http = require("node:http");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const { app, session, shell, BrowserWindow } = require("electron");
const { createBrowserTabs } = require("../../desktop-browser");
const { createAppViews, appPartition, partitionDir } = require("../../desktop-app-views");

const OWNER = "11111111-1111-4111-8111-111111111111";
const SCOPE = `user:${OWNER}`;
const idOf = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const RECT = { x: 0, y: 0, width: 640, height: 400 };
const load = (file) => import(pathToFileURL(path.join(__dirname, "..", "..", "native", file)).href);
const listen = (handler) => new Promise((resolve) => { const server = http.createServer(handler).listen(0, "127.0.0.1", () => resolve(server)); });
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function until(check, ms = 5000) {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (check()) return true; await wait(25); }
  return check();
}
let failed = 0;
const say = (name, ok, note = "") => { if (!ok) failed += 1; console.log(`${ok ? "PASS" : "FAIL"} ${name}${note ? ` — ${note}` : ""}`); };

// The app's page: says what it holds, counts on a timer, and tries the neighbour.
const page = (neighbour) => `<!doctype html><meta charset="utf-8"><title>app</title><body style="background:#2a7">
<script>
  fetch("/seen?jar=" + encodeURIComponent(localStorage.getItem("jar") || "empty"));
  localStorage.setItem("jar", "full");
  setInterval(() => fetch("/tick" + (location.search || "?app=1")), 100);
  fetch("${neighbour}/secret", { mode: "no-cors" }).then(() => fetch("/neighbour?reached=yes"), () => fetch("/neighbour?reached=no"));
  fetch("/api").then((r) => fetch("/own?status=" + r.status));
</script>`;

app.whenReady().then(async () => {
  const hits = [];
  const neighbour = await listen((request, response) => { hits.push(`neighbour ${request.url}`); response.end("secret"); });
  const neighbourUrl = `http://127.0.0.1:${neighbour.address().port}`;
  const server = await listen((request, response) => {
    hits.push(request.url);
    if (request.url.split("?")[0] === "/") return response.writeHead(200, { "Content-Type": "text/html" }).end(page(neighbourUrl));
    return response.end("ok");
  });
  const origin = `http://127.0.0.1:${server.address().port}`;
  const count = (prefix) => hits.filter((hit) => hit.startsWith(prefix)).length;
  const sent = [];

  const win = new BrowserWindow({ width: 800, height: 600, show: true });
  await win.loadURL("about:blank");
  // What main tells the app's page is read here: this window has no page to tell.
  win.webContents.send = (channel, payload) => sent.push({ channel, payload });
  const userData = app.getPath("userData");
  const [{ resolvedClass }, codec] = await Promise.all([load("appProbe.mjs"), load(".generated/omdCodec.mjs")]);
  const pins = new Map();
  const rows = [1, 2].map((n) => ({ _id: idOf(n), endpoints: [{ id: "primary", url: `${origin}/?app=${n}`, origin, network: "loopback" }] }));
  const pausedSaid = (tabId) => sent.some((m) => m.channel === "browser:state" && m.payload.tabId === tabId && m.payload.paused === true);
  const tabs = createBrowserTabs({ mainWindow: () => win, session, shell });
  const views = createAppViews({
    tabs, session, scope: SCOPE, userData,
    apps: { find: (appId) => rows.find((row) => row._id === appId) ?? null, endpointsOf: (row) => row.endpoints, classOf: codec.classOfResolvedAddress, classesOf: (addresses) => resolvedClass(addresses, codec.classOfResolvedAddress), ownPorts: () => [] },
    pinsOf: (appId) => ({ get: (endpoint) => pins.get(`${appId} ${endpoint.id}`), set: (endpoint, word) => pins.set(`${appId} ${endpoint.id}`, word) }),
    toPage: (channel, payload) => sent.push({ channel, payload }),
  });
  const folder = (n) => partitionDir(userData, appPartition(SCOPE, idOf(n)));

  say("nothing exists before the first open", !fs.existsSync(path.join(userData, "Partitions")) && hits.length === 0, `${hits.length} requests`);

  const opened = await views.open("t1", idOf(1));
  tabs.place("t1", RECT);
  await until(() => count("/own") === 1 && count("/neighbour") === 1);
  say("the app opens at its recorded address", opened.ok === true && count("/seen?jar=empty") === 1, JSON.stringify(opened));
  say("its partition is the folder the name promises", fs.existsSync(folder(1)), folder(1));
  say("its own address answers its page", hits.includes("/own?status=200"), hits.filter((hit) => hit.startsWith("/own")).join(" "));
  say("another local service gets nothing from it", hits.includes("/neighbour?reached=no") && count("neighbour ") === 0, `${count("neighbour ")} requests reached it`);

  await views.open("t2", idOf(2));
  await until(() => count("/seen") === 2);
  say("a second app at the same address shares nothing with the first", count("/seen?jar=empty") === 2, hits.filter((hit) => hit.startsWith("/seen")).join(" "));
  const held = await until(() => pausedSaid("t2"));
  await wait(300);
  const heldAt = count("/tick?app=2");
  await wait(1500);
  say("an app opened in the background loads, then is held though it was never shown", held && count("/tick?app=2") === heldAt, `${count("/tick?app=2") - heldAt} ticks in 1.5 s`);
  const again = await views.open("t2", idOf(2));
  await until(() => count("/seen") === 3);
  say("opened again while held, it loads again", again.ok === true && count("/seen?jar=full") === 1, hits.filter((hit) => hit.startsWith("/seen")).join(" "));
  tabs.close("t2");
  await wait(300);

  const running = count("/tick?app=1");
  tabs.place("t1", null);
  const paused = await until(() => pausedSaid("t1"));
  await wait(300);
  const atFreeze = count("/tick?app=1");
  await wait(2500);
  say("a hidden app is frozen and says so: its timers stop", paused && running > 0 && count("/tick?app=1") === atFreeze, `${atFreeze} ticks, then ${count("/tick?app=1") - atFreeze} in 2.5 s`);
  const shot = sent.find((m) => m.channel === "browser:snapshot");
  const jpeg = shot ? Buffer.from(shot.payload.jpeg) : Buffer.alloc(0);
  say("its picture reaches the page as a JPEG", jpeg.length > 1000 && jpeg[0] === 0xff && jpeg[1] === 0xd8 && shot.payload.tabId === "t1", `${jpeg.length} bytes`);

  tabs.place("t1", RECT);
  await until(() => count("/tick?app=1") > atFreeze);
  say("shown again, it runs again", count("/tick?app=1") > atFreeze, `${count("/tick?app=1") - atFreeze} new ticks`);

  await views.forget(idOf(1));
  await wait(300);
  say("a removed app loses its view and its folder", !fs.existsSync(folder(1)) && sent.at(-1).payload.live === false, fs.existsSync(folder(1)) ? "folder still there" : "folder gone");

  const stale = folder(9);
  fs.mkdirSync(stale, { recursive: true });
  const swept = await views.sweep([idOf(2)]);
  say("the start sweep drops the folder of an app that is gone and keeps a live one", swept === 1 && !fs.existsSync(stale) && fs.existsSync(folder(2)), `${swept} removed`);

  app.exit(failed === 0 ? 0 : 1);
}).catch((e) => { console.error("FAIL smoke crashed:", e); app.exit(1); });
