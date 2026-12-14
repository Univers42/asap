"use strict";
// The see-through main window on macOS: the window calls, the guarded IPC and the preload's
// attribute, against fake windows, a fake or temporary fs, and a vm-run preload. The stored mode
// has its own suite (desktop-window-glass-store.test.js).
const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { createWindowGlass, OPAQUE_BACKGROUND } = require("../desktop-window-glass");
const { registerWindowIpc } = require("../desktop-window");
const { senderAllowed } = require("../desktop-guards");
const { THIN, OFF, fakeWindow, loggingFs, userData, stored, restored } = require("./support/window-glass-fakes");

const root = path.join(__dirname, "..");
const source = (file) => fs.readFileSync(path.join(root, file), "utf8");
const BAD_MODES = ["THIN", {}, null, "thin ", undefined, ""];

describe("the window calls (G2-30, G2-31, startup)", () => {
  it("G2-30: on macOS thin clears the background and adds under-window vibrancy with no options; off restores both", () => {
    const { glass, win, later } = restored({ fs: loggingFs([]) });
    assert.equal(glass.supported, true);
    glass.set(win, "thin");
    assert.equal(glass.get(), "thin");
    later();
    glass.set(win, "off");
    assert.deepEqual(win.log, [...THIN, ...OFF]);
    assert.equal(OPAQUE_BACKGROUND, "#111317");
    assert.equal(glass.get(), "off");
  });

  it("G2-31: off macOS it is unsupported, and set(thin) touches neither the window nor the file", () => {
    for (const platform of ["linux", "win32"]) {
      const log = [];
      const { glass, win } = restored({ fs: loggingFs(log), log, platform });
      assert.equal(glass.supported, false);
      assert.deepEqual(glass.set(win, "thin"), { ok: false, mode: "off" });
      assert.deepEqual(glass.set(win, "off"), { ok: false, mode: "off" });
      assert.deepEqual(log, [], platform);
    }
  });

  it("startup: a stored thin is painted on macOS and ignored elsewhere", () => {
    const dir = userData();
    fs.writeFileSync(stored(dir), '{"mode":"thin"}', { mode: 0o600 });
    const mac = createWindowGlass({ platform: "darwin", fs, userData: dir });
    const win = fakeWindow();
    mac.restore(win);
    assert.deepEqual(win.log, THIN);
    assert.equal(mac.get(), "thin");
    const linux = createWindowGlass({ platform: "linux", fs, userData: dir });
    const other = fakeWindow();
    linux.restore(other);
    assert.deepEqual(other.log, []);
    assert.equal(linux.get(), "off");
  });

  it("startup: main.js paints the stored mode on the new window before it is shown or loaded", () => {
    const body = source("main.js").split("function createWindow()")[1].split("\n}\n")[0];
    const restore = body.indexOf("glass.restore(win);");
    assert.ok(restore > body.indexOf("mainWindow = win;"));
    assert.ok(restore < body.indexOf('win.once("ready-to-show"'));
    assert.ok(restore < body.indexOf("win.loadURL("));
  });
});

// The main window's top frame, the same window's sub-frame, another window, and a remote profile.
function ipcSetup() {
  const handle = new Map();
  const ipcMain = { on: () => {}, handle: (name, fn) => handle.set(name, fn) };
  const log = [];
  const contents = (url) => { const c = { mainFrame: { url } }; return c; };
  const main = { ...fakeWindow(log), webContents: contents("app://osionos/index.html") };
  let current = main;
  const glass = createWindowGlass({ platform: "darwin", fs: loggingFs(log), userData: "/u" });
  glass.restore(main);
  registerWindowIpc(ipcMain, { allowed: (e) => senderAllowed(e, current && current.webContents), current: () => current, workAreaOf: () => ({}), glass });
  const top = { sender: main.webContents, senderFrame: main.webContents.mainFrame };
  const call = (name, event, ...args) => handle.get(name)(event, ...args);
  return { main, log, top, call, glass, become: (win) => { current = win; }, contents };
}

describe("the window glass IPC (G2-23, G2-32)", () => {
  it("G2-23: a foreign sender or a sub-frame is refused, with no window call and nothing written", () => {
    const s = ipcSetup();
    const other = s.contents("app://osionos/index.html");
    const refused = [
      { sender: other, senderFrame: other.mainFrame },
      { sender: s.main.webContents, senderFrame: { url: "app://osionos/index.html" } },
      { sender: s.main.webContents, senderFrame: null },
    ];
    for (const event of refused) {
      assert.deepEqual(s.call("win:glass-set", event, "thin"), { ok: false, mode: "off" });
      assert.equal(s.call("win:glass-get", event), "off");
    }
    assert.deepEqual(s.log, []);
  });

  it("G2-23: only the exact strings off and thin are taken", () => {
    const s = ipcSetup();
    for (const mode of BAD_MODES) assert.deepEqual(s.call("win:glass-set", s.top, mode), { ok: false, mode: "off" }, String(mode));
    assert.deepEqual(s.log, []);
    assert.deepEqual(s.call("win:glass-set", s.top, "thin"), { ok: true, mode: "thin" });
    for (const mode of BAD_MODES) assert.deepEqual(s.call("win:glass-set", s.top, mode), { ok: false, mode: "thin" }, String(mode));
    assert.equal(s.call("win:glass-get", s.top), "thin");
    assert.equal(s.log.filter(([name]) => name === "write").length, 1);
    assert.deepEqual(s.log.slice(0, 2), THIN, "painted on the window main restored");
  });

  it("G2-32: a remote profile in the main slot cannot drive the glass, and no other window module knows it", () => {
    const s = ipcSetup();
    const remote = { ...fakeWindow(s.log), webContents: s.contents("https://baas.example/") };
    s.become(remote);
    assert.deepEqual(s.call("win:glass-set", { sender: remote.webContents, senderFrame: remote.webContents.mainFrame }, "thin"), { ok: false, mode: "off" });
    assert.deepEqual(s.glass.set(remote, "thin"), { ok: false, mode: "off" }, "even past the sender check: it is not the window main restored");
    assert.deepEqual(s.log, []);
    const users = fs.readdirSync(root).filter((f) => f.endsWith(".js") && /desktop-window-glass/.test(source(f)));
    assert.deepEqual(users.sort(), ["desktop-terminal-view.js", "main.js"]);
    assert.match(source("desktop-terminal-view.js"), /const \{ OPAQUE_BACKGROUND \} = require\("\.\/desktop-window-glass"\);/);
    for (const file of ["desktop-server-window.js", "desktop-mounts-window.js", "desktop-machines.js", "desktop-profiles.js", "desktop-browser.js", "desktop-browser-view.js"]) {
      assert.doesNotMatch(source(file), /glass|setVibrancy|vibrancy/i, file);
    }
    const main = source("main.js");
    assert.equal(main.match(/glass\.\w+\(/g).join(), "glass.restore(", "main.js only restores; set is reached through the guarded IPC");
    assert.match(main, /registerWindowIpc\(ipcMain, \{ allowed: appTopFrame, current: \(\) => mainWindow, workAreaOf, glass \}\);/);
    assert.doesNotMatch(main, /vibrancy/i);
  });
});

// The preload in a vm: an html element that records the attribute, and a localStorage that fails
// the test if anything reads it.
function runPreload({ argv, mode = "off", setResult = { ok: true, mode: "thin" }, early = false, origin = "app://osionos" }) {
  const attributes = new Map();
  const html = { setAttribute: (k, v) => attributes.set(k, v), removeAttribute: (k) => attributes.delete(k) };
  const loaded = [];
  const document = {
    documentElement: early ? null : html,
    addEventListener: (name, fn) => loaded.push([name, fn]),
  };
  const calls = [];
  const ipcRenderer = {
    invoke: (...args) => { calls.push(args); return Promise.resolve(args[0] === "win:glass-get" ? mode : setResult); },
    send: () => {}, on: () => {}, removeListener: () => {},
  };
  const exposed = {};
  const electron = { contextBridge: { exposeInMainWorld: (name, api) => { exposed[name] = api; } }, ipcRenderer };
  const sandbox = { require: (id) => (id === "electron" ? electron : require(id)), process: { argv }, location: { origin }, window: { postMessage() {} }, document };
  const trap = { get: () => { throw new Error("the preload read localStorage"); } };
  for (const scope of [sandbox, sandbox.window]) Object.defineProperty(scope, "localStorage", trap);
  vm.runInNewContext(source("preload.js"), sandbox);
  const ready = () => { document.documentElement = html; for (const [, fn] of loaded) fn(); };
  return { api: exposed.osionosDesktop.windowGlass, exposed: exposed.osionosDesktop, attributes, calls, loaded, ready };
}
const settle = () => new Promise((resolve) => setImmediate(resolve));
const GLASS = ["--osionos-window-glass"];

describe("the preload's attribute (G2-25)", () => {
  it("at load it asks main and shows main's mode on <html>; off leaves no attribute", async () => {
    const thin = runPreload({ argv: GLASS, mode: "thin" });
    await settle();
    assert.equal(thin.api.supported, true);
    assert.equal(thin.attributes.get("data-window-glass"), "thin");
    const off = runPreload({ argv: GLASS, mode: "off" });
    await settle();
    assert.equal(off.attributes.has("data-window-glass"), false);
    assert.deepEqual(off.calls, [["win:glass-get"]]);
  });

  it("before <html> exists it waits for DOMContentLoaded", async () => {
    const p = runPreload({ argv: GLASS, mode: "thin", early: true });
    await settle();
    assert.equal(p.loaded[0][0], "DOMContentLoaded");
    p.ready();
    assert.equal(p.attributes.get("data-window-glass"), "thin");
  });

  it("after a change it applies main's answer, and keeps the attribute when main refused", async () => {
    const p = runPreload({ argv: GLASS, mode: "off", setResult: { ok: true, mode: "thin" } });
    await settle();
    assert.deepEqual(await p.api.set("thin"), { ok: true, mode: "thin" });
    assert.equal(p.attributes.get("data-window-glass"), "thin");
    assert.deepEqual(p.calls.at(-1), ["win:glass-set", "thin"]);
    const refused = runPreload({ argv: GLASS, mode: "thin", setResult: { ok: false, mode: "off" } });
    await settle();
    await refused.api.set("off");
    assert.equal(refused.attributes.get("data-window-glass"), "thin");
    assert.equal(await refused.api.get(), "thin");
  });

  it("without the macOS flag it is unsupported and touches no document at load", async () => {
    const p = runPreload({ argv: [], mode: "thin" });
    await settle();
    assert.equal(p.api.supported, false);
    assert.deepEqual(p.calls, []);
    assert.equal(p.attributes.size, 0);
    assert.doesNotMatch(source("preload.js"), /localStorage/);
    assert.match(source("main.js"), /\.\.\.\(glass\.supported \? \["--osionos-window-glass"\] : \[\]\)/);
  });

  it("a page of another origin (a machine window inherits this preload) is not handed the API at all", async () => {
    const p = runPreload({ argv: GLASS, mode: "thin", origin: "http://127.0.0.1:8080" });
    await settle();
    assert.equal("windowGlass" in p.exposed, false);
    assert.deepEqual(p.calls, []);
    assert.equal(p.attributes.size, 0);
  });
});
