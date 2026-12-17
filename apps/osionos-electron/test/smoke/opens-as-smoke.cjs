"use strict";
// A program that opens as a web address, against real Chromium sessions (ruling apps-one-runtime
// OR11, OR12, OR15). The unit tests use fake sessions; this proves that the six clears empty a kept
// partition, that its permission refusals hold for desktop capture from any frame, and that forget
// leaves no byte and no folder.
//   HOME=<empty dir> xvfb-run -a node_modules/.bin/electron --no-sandbox --user-data-dir=<empty dir> test/smoke/opens-as-smoke.cjs
// Asks nothing outside 127.0.0.1, exits 0 when every line is PASS.
// Needs native/.generated/omdCodec.mjs (node native/build-codec.mjs).

const fs = require("node:fs");
const http = require("node:http");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const { app, session, shell, BrowserWindow } = require("electron");
const { createBrowserTabs } = require("../../desktop-browser");
const { createAppViews, programPartition, partitionDir } = require("../../desktop-app-views");

const OWNER = "11111111-1111-4111-8111-111111111111";
const SCOPE = `user:${OWNER}`;
const KEPT = "22222222-2222-4222-8222-222222222222";
const CYCLES = 20;
const load = (file) => import(pathToFileURL(path.join(__dirname, "..", "..", "native", file)).href);
const listen = (handler) => new Promise((resolve) => { const server = http.createServer(handler).listen(0, "127.0.0.1", () => resolve(server)); });
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
let failed = 0;
const say = (name, ok, note = "") => { if (!ok) failed += 1; console.log(`${ok ? "PASS" : "FAIL"} ${name}${note ? ` — ${note}` : ""}`); };

// The legacy desktop constraint with no source id: Electron answers it with the whole screen once
// the session grants "media", which the control window below proves on this display.
const ASK_SCREEN = `navigator.mediaDevices.getUserMedia({ audio: false, video: { mandatory: { chromeMediaSource: "desktop" } } })
  .then((stream) => { stream.getTracks().forEach((track) => track.stop()); return "resolved"; }, (e) => "rejected " + e.name)`;
const ASK_DISPLAY = `navigator.mediaDevices.getDisplayMedia({ video: true })
  .then((stream) => { stream.getTracks().forEach((track) => track.stop()); return "resolved"; }, (e) => "rejected " + e.name)`;
const IDB = `(mode, value) => new Promise((resolve) => {
  const open = indexedDB.open("jar", 1);
  open.onupgradeneeded = () => open.result.createObjectStore("s");
  open.onerror = () => resolve("error");
  open.onsuccess = () => {
    const tx = open.result.transaction("s", mode);
    const asked = mode === "readwrite" ? tx.objectStore("s").put(value, "k") : tx.objectStore("s").get("k");
    tx.oncomplete = () => { open.result.close(); resolve(asked.result ?? "empty"); };
    tx.onerror = () => { open.result.close(); resolve("error"); };
  };
})`;
const READ = `(async () => ({ cookie: document.cookie.includes("jar=full"), local: localStorage.getItem("jar") ?? "empty", idb: await (${IDB})("readonly") }))()`;
const WRITE = `(async () => {
  document.cookie = "jar=full; max-age=3600";
  localStorage.setItem("jar", "full");
  await (${IDB})("readwrite", "full");
  return (await fetch("/cached")).text();
})()`;

// The page's iframe is another origin (another port), let through the permissions policy so the
// refusal it meets is the session's, not the frame attribute's.
const page = (frameOrigin) => `<!doctype html><meta charset="utf-8"><title>program</title><body>
<iframe src="${frameOrigin}/frame" allow="camera *; microphone *; display-capture *"></iframe>`;

async function asks(win) {
  const frame = win.webContents.mainFrame.frames.find((child) => child.url.endsWith("/frame"));
  return {
    top: await win.webContents.executeJavaScript(ASK_SCREEN, true),
    frame: frame ? await frame.executeJavaScript(ASK_SCREEN, true) : "no frame",
    display: await win.webContents.executeJavaScript(ASK_DISPLAY, true),
  };
}

async function openWindow(partition, url) {
  const win = new BrowserWindow({ width: 640, height: 400, show: true, webPreferences: { partition } });
  await win.loadURL(url);
  const end = Date.now() + 5000;
  while (Date.now() < end && !win.webContents.mainFrame.frames.some((child) => child.url.endsWith("/frame"))) await wait(25);
  return win;
}

async function closeWindow(win) {
  const closed = new Promise((resolve) => win.once("closed", resolve));
  win.destroy();
  await closed;
}

app.whenReady().then(async () => {
  let cachedHits = 0;
  const framer = await listen((_request, response) => response.writeHead(200, { "Content-Type": "text/html" }).end("<!doctype html><title>frame</title>"));
  const frameOrigin = `http://127.0.0.1:${framer.address().port}`;
  const server = await listen((request, response) => {
    if (request.url === "/cached") { cachedHits += 1; return response.writeHead(200, { "Cache-Control": "max-age=3600", "Content-Type": "text/plain" }).end("x".repeat(4096)); }
    return response.writeHead(200, { "Content-Type": "text/html" }).end(page(frameOrigin));
  });
  const origin = `http://127.0.0.1:${server.address().port}`;
  const userData = app.getPath("userData");
  const [{ resolvedClass }, codec, opensAs] = await Promise.all([load("appProbe.mjs"), load(".generated/omdCodec.mjs"), load("opensAs.mjs")]);
  const appId = opensAs.programAppId("p0123456789abcdef");
  const name = programPartition(SCOPE, KEPT);
  const folder = partitionDir(userData, name);
  const programFolders = () => (fs.existsSync(path.join(userData, "Partitions")) ? fs.readdirSync(path.join(userData, "Partitions")) : []);

  const host = new BrowserWindow({ width: 800, height: 600, show: true });
  await host.loadURL("about:blank");
  const tabs = createBrowserTabs({ mainWindow: () => host, session, shell });
  const views = createAppViews({
    tabs, session, scope: SCOPE, userData, toPage: () => {},
    apps: { find: () => null, endpointsOf: () => [], classOf: codec.classOfResolvedAddress, classesOf: (addresses) => resolvedClass(addresses, codec.classOfResolvedAddress), ownPorts: () => [] },
    pinsOf: () => ({ get: () => undefined, set: () => {} }),
    programs: { find: async (asked) => (asked === appId ? { origin, partition: KEPT } : null) },
  });

  // The program's own session, made and hardened by the views as a click on the app makes it.
  await views.open("t1", appId);
  tabs.close("t1");
  const ses = session.fromPartition(name);
  // A program's rule refuses a home that answers from loopback (ADDRESS_CHANGED), and this smoke
  // asks nothing outside 127.0.0.1: its request filters are lifted. refuseEverything stays.
  ses.webRequest.onBeforeRequest(null);
  ses.webRequest.onHeadersReceived(null);

  // A session that grants everything, on the same pages: a refusal below is the program session's.
  const control = session.fromPartition("opens-as-smoke-control");
  control.setPermissionRequestHandler((_contents, _permission, callback) => callback(true));
  control.setPermissionCheckHandler(() => true);
  control.setDisplayMediaRequestHandler((request, callback) => callback({ video: request.frame }));
  const controlWin = await openWindow("opens-as-smoke-control", `${origin}/`);
  const granted = await asks(controlWin);
  await closeWindow(controlWin);
  say("the control session gets the screen from the top frame and from the other origin's frame", granted.top === "resolved" && granted.frame === "resolved", JSON.stringify(granted));

  let win = await openWindow(name, `${origin}/`);
  const refused = await asks(win);
  say("OR12: the program's partition refuses the screen to its top frame", refused.top.startsWith("rejected"), refused.top);
  say("OR12: and to another origin's frame inside it", refused.frame.startsWith("rejected"), refused.frame);
  say("OR12: and getDisplayMedia, which it has no handler for", refused.display.startsWith("rejected"), refused.display);

  await win.webContents.executeJavaScript(WRITE);
  const written = await win.webContents.executeJavaScript(READ);
  const stored = await opensAs.storageBytes(folder);
  say("the page stores a cookie, localStorage, IndexedDB and a cached response in the kept partition",
    written.cookie && written.local === "full" && written.idb === "full" && cachedHits === 1 && stored > 0, `${JSON.stringify(written)}, ${cachedHits} fetch, ${stored} bytes`);

  const cycles = [];
  for (let n = 0; n < CYCLES; n += 1) {
    await closeWindow(win);
    await views.clearProgram(appId, KEPT);
    const cookies = (await ses.cookies.get({})).length;
    win = await openWindow(name, `${origin}/`);
    const before = cachedHits;
    const read = await win.webContents.executeJavaScript(READ);
    await win.webContents.executeJavaScript(WRITE);
    const emptied = cookies === 0 && !read.cookie && read.local === "empty" && read.idb === "empty" && cachedHits === before + 1;
    cycles.push({ emptied, folders: programFolders().length, sameSession: session.fromPartition(name) === ses, note: emptied ? "" : JSON.stringify({ cookies, read, fetched: cachedHits - before }) });
  }
  const notEmptied = cycles.filter((cycle) => !cycle.emptied);
  say(`OR11: ${CYCLES} address changes empty the kept partition in place, every probe each time`, notEmptied.length === 0, notEmptied.map((cycle) => cycle.note).join(" | ") || `${CYCLES}/${CYCLES} empty`);
  say(`OR11: one partition folder across the ${CYCLES} changes`, cycles.every((cycle) => cycle.folders === 1 && cycle.sameSession), cycles.map((cycle) => cycle.folders).join(","));
  const after = await asks(win);
  say(`OR12: after ${CYCLES} in-place clears the partition still refuses the screen`, after.top.startsWith("rejected") && after.frame.startsWith("rejected"), JSON.stringify(after));

  await closeWindow(win);
  await views.forgetProgram(appId, KEPT);
  const right = { bytes: await opensAs.storageBytes(folder), present: fs.existsSync(folder) };
  await wait(1000);
  const later = { bytes: await opensAs.storageBytes(folder), present: fs.existsSync(folder) };
  say("OR15: forget leaves 0 bytes and no folder for the program", right.bytes === 0 && !right.present && later.bytes === 0 && !later.present, `${JSON.stringify(right)}, 1 s later ${JSON.stringify(later)}`);

  server.close();
  framer.close();
  app.exit(failed === 0 ? 0 : 1);
}).catch((e) => { console.error("FAIL smoke crashed:", e); app.exit(1); });
