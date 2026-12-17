"use strict";
// The permission default every session gets (groot ruling native-views NV0, NV1-NV3).
const test = require("node:test");
const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const fs = require("node:fs");
const path = require("node:path");
const { fakeSession } = require("./support/fake-browser");
const { installPermissionDefault, guardEverySession } = require("../desktop-permissions");

const APP = "app://osionos";
const SERVER = "https://baas.example.com";
const MAIN = "app://osionos/index.html#bridge_token=t";

// What Electron 44.8.0 hands the request handler (measured, scratch probe nv0-probe): a desktop or
// screen capture asks "media" with mediaTypes [], the microphone with ["audio"].
const request = (ses, permission, details) => {
  let answer = "unanswered";
  ses.handlers.request({}, permission, (granted) => { answer = granted; }, details);
  return answer;
};
const check = (ses, permission, requestingOrigin, details) => ses.handlers.check({}, permission, requestingOrigin, details);
const mainFrame = (requestingUrl, extra = {}) => ({ isMainFrame: true, requestingUrl, ...extra });

function allowing(origins = [APP]) {
  const ses = fakeSession();
  installPermissionDefault(ses, origins);
  return ses;
}

test("with no allowlist the session refuses every request, check and device", () => {
  const ses = fakeSession();
  installPermissionDefault(ses);
  for (const permission of ["clipboard-read", "clipboard-sanitized-write", "media", "notifications", "fullscreen", "display-capture"]) {
    assert.equal(request(ses, permission, mainFrame(MAIN, { mediaTypes: ["audio"] })), false, permission);
    assert.equal(check(ses, permission, `${APP}/`, { isMainFrame: true, mediaType: "audio" }), false, permission);
  }
  assert.equal(ses.handlers.device({ deviceType: "usb", origin: APP }), false);
});

test("the main frame of the app page may read and write the clipboard", () => {
  const ses = allowing();
  assert.equal(request(ses, "clipboard-read", mainFrame(MAIN)), true);
  assert.equal(request(ses, "clipboard-sanitized-write", mainFrame(MAIN)), true);
  assert.equal(check(ses, "clipboard-read", `${APP}/`, { isMainFrame: true }), true);
  assert.equal(check(ses, "clipboard-sanitized-write", `${APP}/`, { isMainFrame: true }), true);
});

test("the microphone alone is the only capture the app page gets", () => {
  const ses = allowing();
  assert.equal(request(ses, "media", mainFrame(MAIN, { mediaTypes: ["audio"] })), true);
  assert.equal(check(ses, "media", `${APP}/`, { isMainFrame: true, mediaType: "audio" }), true);
  // [] is what a desktop or screen capture asks with, audio or not (measured).
  for (const mediaTypes of [[], ["video"], ["audio", "video"], ["video", "audio"], ["audio", "audio"], undefined, "audio"]) {
    assert.equal(request(ses, "media", mainFrame(MAIN, { mediaTypes })), false, JSON.stringify(mediaTypes));
  }
  for (const mediaType of ["video", "unknown", undefined]) {
    assert.equal(check(ses, "media", `${APP}/`, { isMainFrame: true, mediaType }), false, String(mediaType));
  }
});

test("a subframe gets nothing, even on the app's own origin", () => {
  const ses = allowing();
  for (const [permission, mediaTypes] of [["clipboard-read"], ["clipboard-sanitized-write"], ["media", ["audio"]], ["media", []]]) {
    assert.equal(request(ses, permission, { isMainFrame: false, requestingUrl: MAIN, mediaTypes }), false, permission);
    assert.equal(check(ses, permission, `${APP}/`, { isMainFrame: false, mediaType: "audio", embeddingOrigin: `${APP}/` }), false, permission);
  }
});

test("a main frame of any other origin gets nothing", () => {
  const ses = allowing();
  for (const url of ["app://files/index.html", "app://terminal/index.html", "app://osionos.evil/index.html", "https://osionos/", "http://127.0.0.1:4100/", "file:///etc/passwd", "not a url", "", undefined]) {
    assert.equal(request(ses, "clipboard-read", mainFrame(url)), false, String(url));
    assert.equal(request(ses, "media", mainFrame(url, { mediaTypes: ["audio"] })), false, String(url));
    assert.equal(check(ses, "clipboard-read", url, { isMainFrame: true }), false, String(url));
  }
});

test("every permission outside the list is refused to the app page", () => {
  const ses = allowing();
  for (const permission of ["notifications", "fullscreen", "geolocation", "openExternal", "pointerLock", "display-capture", "midiSysex", "fileSystem", "mediaKeySystem", "local-network-access", "clipboard-write", "unknown"]) {
    assert.equal(request(ses, permission, mainFrame(MAIN, { mediaTypes: ["audio"] })), false, permission);
    assert.equal(check(ses, permission, `${APP}/`, { isMainFrame: true, mediaType: "audio" }), false, permission);
  }
  assert.equal(ses.handlers.device({ deviceType: "hid", origin: APP }), false);
});

test("the server origin the owner chose is allowed by origin, port included", () => {
  const ses = allowing([APP, SERVER]);
  assert.equal(request(ses, "clipboard-read", mainFrame(`${SERVER}/workspace?x=1`)), true);
  assert.equal(request(ses, "media", mainFrame(`${SERVER}/`, { mediaTypes: ["audio"] })), true);
  assert.equal(request(ses, "clipboard-read", mainFrame("https://baas.example.com:8443/")), false);
  assert.equal(request(ses, "clipboard-read", mainFrame("http://baas.example.com/")), false);
  assert.equal(request(ses, "clipboard-read", mainFrame("https://evil.baas.example.com/")), false);
});

test("an allowlist entry with no origin is ignored rather than matching a missing one", () => {
  const ses = allowing([null, undefined, "", "not a url", APP]);
  assert.equal(request(ses, "clipboard-read", mainFrame(undefined)), false);
  assert.equal(request(ses, "clipboard-read", mainFrame("not a url")), false);
  assert.equal(request(ses, "clipboard-read", mainFrame(MAIN)), true);
});

// E17 in the ruling: the sessions that had no handler, plus the two partitions that had their own copy.
const CONSTRUCTION_SITES = [
  ["main window, default session", "default"],
  ["terminal view, default session", "default"],
  ["remote server windows", "persist:server-0123456789abcdef"],
  ["server chooser", "server-chooser"],
  ["mounts window", "mounts-window"],
  ["web tab", "persist:osionos-browser"],
  ["an app's own partition", "persist:app:w-00000000-0000-4000-8000-000000000000:00000000-0000-4000-8000-000000000001"],
  ["app health, direct", "app-health-direct"],
  ["app health, system proxy", "app-health"],
];

function fakeApp() {
  const app = new EventEmitter();
  let ready;
  app.whenReady = () => new Promise((resolve) => { ready = resolve; });
  app.becomeReady = () => ready();
  return app;
}

test("every session made after the guard is installed gets the default, and the default session at ready", async () => {
  const app = fakeApp();
  const defaultSession = fakeSession();
  const atReady = guardEverySession({ app, session: { get defaultSession() { return defaultSession; } } }, [APP]);
  assert.equal(app.listenerCount("session-created"), 1);
  const made = new Map([["default", defaultSession]]);
  for (const [, name] of CONSTRUCTION_SITES) {
    if (made.has(name)) continue;
    const ses = fakeSession();
    made.set(name, ses);
    app.emit("session-created", ses);
  }
  assert.equal(defaultSession.handlers.request, undefined, "the default session is not touched before ready");
  app.becomeReady();
  await atReady;
  for (const [site, name] of CONSTRUCTION_SITES) {
    const ses = made.get(name);
    assert.equal(typeof ses.handlers.request, "function", site);
    assert.equal(typeof ses.handlers.check, "function", site);
    assert.equal(typeof ses.handlers.device, "function", site);
    assert.equal(request(ses, "media", mainFrame(MAIN, { mediaTypes: [] })), false, site);
    assert.equal(request(ses, "media", { isMainFrame: false, requestingUrl: "https://127.0.0.1:9474/frame", mediaTypes: [] }), false, site);
  }
});

// Caveat: a text scan of the sources. It catches a new `partition:` or `fromPartition(` name and a
// session-created listener left out of main.js; a session made some other way (a Session object
// passed in) is still covered at run time by session-created, but is not listed here.
const ROOT = path.join(__dirname, "..");
const SOURCE_DIRS = ["", "native"];
const sources = () => SOURCE_DIRS.flatMap((dir) => fs.readdirSync(path.join(ROOT, dir))
  .filter((f) => /\.(c|m)?js$/.test(f))
  .map((f) => [path.join(dir, f), fs.readFileSync(path.join(ROOT, dir, f), "utf8")]));

test("main.js guards every session before ready, with the app origin and the chosen server", () => {
  const main = fs.readFileSync(path.join(ROOT, "main.js"), "utf8");
  const guard = main.indexOf("guardEverySession(");
  assert.ok(guard > 0, "main.js calls guardEverySession");
  assert.ok(guard < main.indexOf("app.whenReady("), "the guard is registered before ready");
  assert.match(main.slice(guard, main.indexOf("\n", guard)), /\{ app, session \}, \["app:\/\/osionos", PROFILE\.origin\]/);
});

test("the permission handlers are set in one place only", () => {
  const setters = sources().filter(([, text]) => /setPermission(Request|Check)Handler|setDevicePermissionHandler|setDisplayMediaRequestHandler/.test(text)).map(([f]) => f);
  assert.deepEqual(setters, ["desktop-permissions.js"]);
});

test("every named partition in the sources is one the guard test covers", () => {
  const covered = new Set(CONSTRUCTION_SITES.map(([, name]) => name));
  const named = new Set();
  for (const [, text] of sources()) {
    for (const m of text.matchAll(/partition:\s*"([^"]+)"|PARTITION = "([^"]+)"|PARTITIONS = Object\.freeze\(\{([^}]+)\}/g)) {
      if (m[3]) for (const v of m[3].matchAll(/"([^"]+)"/g)) named.add(v[1]);
      else named.add(m[1] || m[2]);
    }
  }
  assert.ok(named.size >= 5, `the scan found the known partitions: ${[...named]}`);
  for (const name of named) assert.ok(covered.has(name), `partition "${name}" is not in CONSTRUCTION_SITES`);
});
