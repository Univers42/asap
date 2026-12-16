"use strict";
// What an app opened in the background can do to the owner's screen while its page loads
// (ruling apps-os AO12, AO36, AO37): focus, a new window, full screen, a notification, a dialog.
// A view that was never shown is frozen once its page has loaded, so the load is the only time
// its script runs unseen.
//   xvfb-run -a node_modules/.bin/electron --no-sandbox --user-data-dir=<empty dir> test/smoke/app-quiet-smoke.cjs
// Asks nothing outside 127.0.0.1, exits 0 when every line is PASS.
// Needs native/.generated/omdCodec.mjs (node native/build-codec.mjs).
// Caveat: X windows are counted with xwininfo on the virtual display; without a window manager
// "focused" is what Electron believes, so the focus lines prove nothing about a real desktop.

const http = require("node:http");
const path = require("node:path");
const { execFileSync } = require("node:child_process");
const { pathToFileURL } = require("node:url");
const { app, session, shell, webContents, BrowserWindow } = require("electron");
const { createBrowserTabs } = require("../../desktop-browser");
const { createAppViews } = require("../../desktop-app-views");

const SCOPE = "user:11111111-1111-4111-8111-111111111111";
const load = (file) => import(pathToFileURL(path.join(__dirname, "..", "..", "native", file)).href);
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function until(check, ms = 5000) {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (check()) return true; await wait(25); }
  return check();
}
let failed = 0;
const say = (name, ok, note = "") => { if (!ok) failed += 1; console.log(`${ok ? "PASS" : "FAIL"} ${name}${note ? ` — ${note}` : ""}`); };
const mappedWindows = () => execFileSync("xwininfo", ["-root", "-tree"], { encoding: "utf8", timeout: 5000 }).split("\n").filter((line) => /^\s+0x[0-9a-f]+ /.test(line) && !/ 1x1\+/.test(line)).length;

// One app per ask, so an ask that never returns (a dialog left open) or moves the page hides no other.
const ASKS = {
  nothing: `tell("done");`,
  focus: `window.focus(); tell("done");`,
  open: `tell(window.open("/popup") ? "window" : "none");`,
  fullscreen: `document.documentElement.requestFullscreen().then(() => tell("entered"), () => tell("refused"));`,
  notification: `Notification.requestPermission().then(tell, () => tell("failed"));`,
  confirm: `tell(String(confirm("Leave?")));`,
};
const NAMES = Object.keys(ASKS);
const idOf = (name) => `00000000-0000-4000-8000-${String(NAMES.indexOf(name) + 1).padStart(12, "0")}`;
const page = (name) => `<!doctype html><meta charset="utf-8"><title>app</title><body>
<script>
  const tell = (what) => fetch("/said?${name}=" + what);
  ${ASKS[name]}
</script>`;

app.whenReady().then(async () => {
  const hits = [];
  const server = await new Promise((resolve) => {
    const made = http.createServer((request, response) => {
      hits.push(request.url);
      const name = new URL(request.url, "http://app").searchParams.get("ask");
      if (name in ASKS) return response.writeHead(200, { "Content-Type": "text/html" }).end(page(name));
      return response.end("ok");
    }).listen(0, "127.0.0.1", () => resolve(made));
  });
  const origin = `http://127.0.0.1:${server.address().port}`;
  const said = (name) => hits.find((hit) => hit.startsWith(`/said?${name}=`))?.split("=")[1];

  const win = new BrowserWindow({ width: 800, height: 600, show: true });
  await win.loadURL("about:blank");
  const sent = [];
  win.webContents.send = (channel, payload) => sent.push({ channel, payload });
  const [{ resolvedClass }, codec] = await Promise.all([load("appProbe.mjs"), load(".generated/omdCodec.mjs")]);
  const rows = NAMES.map((name) => ({ _id: idOf(name), endpoints: [{ id: "primary", url: `${origin}/?ask=${name}`, origin, network: "loopback" }] }));
  const pins = new Map();
  const handed = [];
  const tabs = createBrowserTabs({ mainWindow: () => win, session, shell: { ...shell, openExternal: async (url) => { handed.push(url); } } });
  const views = createAppViews({
    tabs, session, scope: SCOPE, userData: app.getPath("userData"),
    apps: { find: (appId) => rows.find((row) => row._id === appId) ?? null, endpointsOf: (row) => row.endpoints, classOf: codec.classOfResolvedAddress, classesOf: (addresses) => resolvedClass(addresses, codec.classOfResolvedAddress), ownPorts: () => [] },
    pinsOf: (appId) => ({ get: (endpoint) => pins.get(`${appId} ${endpoint.id}`), set: (endpoint, word) => pins.set(`${appId} ${endpoint.id}`, word) }),
    toPage: (channel, payload) => sent.push({ channel, payload }),
  });
  const look = () => ({ windows: BrowserWindow.getAllWindows().length, mapped: mappedWindows(), keyboard: win.webContents.isFocused(), full: win.isFullScreen() });

  // The app is opened behind the owner's page, asks, and is looked at; what changed is the answer.
  // Chromium drops a start-up window of its own during the first ask, so only a window that
  // appears counts as drawn.
  async function ask(name, ms = 3000) {
    win.webContents.focus();
    await until(() => win.webContents.isFocused(), 1000);
    const before = look();
    await views.open(name, idOf(name));
    const answered = await until(() => said(name) !== undefined, ms);
    await wait(300);
    const after = look();
    const view = webContents.getAllWebContents().find((contents) => contents.getURL().includes(`ask=${name}`) || (name === "open" && contents.getURL().endsWith("/popup")));
    const quiet = after.windows === before.windows && after.mapped <= before.mapped && before.keyboard && after.keyboard && !after.full && !(view && view.isFocused());
    const note = `${name}=${answered ? said(name) : "never returned"}; windows ${before.windows} → ${after.windows}, X windows ${before.mapped} → ${after.mapped}, keyboard with the owner's page ${before.keyboard} → ${after.keyboard}, with the app ${view ? view.isFocused() : "no view"}`;
    tabs.close(name);
    await wait(200);
    return { answer: answered ? said(name) : null, quiet, note };
  }

  const nothing = await ask("nothing");
  say("an app opened in the background changes nothing on screen", nothing.answer === "done" && nothing.quiet, nothing.note);
  const focus = await ask("focus");
  say("window.focus() leaves the keyboard where it was", focus.answer === "done" && focus.quiet, focus.note);
  const open = await ask("open");
  say("window.open opens no window and hands nothing to the system", open.answer === "none" && open.quiet && handed.length === 0, `${open.note}; ${handed.length} handed over`);
  const fullscreen = await ask("fullscreen");
  say("full screen is refused", fullscreen.answer === "refused" && fullscreen.quiet, fullscreen.note);
  const notification = await ask("notification");
  say("a notification is denied", notification.answer === "denied" && notification.quiet, notification.note);
  const confirmed = await ask("confirm");
  say("a dialog asked during the load answers no and draws nothing", confirmed.answer === "false" && confirmed.quiet, confirmed.note);

  app.exit(failed === 0 ? 0 : 1);
}).catch((e) => { console.error("FAIL smoke crashed:", e); app.exit(1); });
