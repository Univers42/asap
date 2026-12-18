"use strict";
const test = require("node:test");
const assert = require("node:assert");
const { EventEmitter } = require("node:events");
const { toggleMaximize, reportMaximized, reportFullScreen, titleBarOptions, hasNativeButtons, buttonPosition, registerWindowIpc } = require("../desktop-window");

const AREA = { x: 0, y: 30, width: 1920, height: 960 };

// A window whose isMaximized() never turns true, like a frameless window on macOS.
function macFrameless(bounds) {
  return {
    bounds,
    getBounds() { return { ...this.bounds }; },
    isMaximized: () => false,
    isFullScreen: () => false,
    maximize() { this.bounds = { ...AREA }; },
    unmaximize() { throw new Error("unmaximize on a window that says it is not maximized"); },
    setBounds(b) { this.bounds = { ...b }; },
  };
}

test("restores a frameless macOS window whose isMaximized() stays false", () => {
  const win = macFrameless({ x: 320, y: 60, width: 1280, height: 832 });
  assert.strictEqual(toggleMaximize(win, AREA), "maximized");
  assert.deepStrictEqual(win.bounds, AREA);
  assert.strictEqual(toggleMaximize(win, AREA), "restored");
  assert.deepStrictEqual(win.bounds, { x: 320, y: 60, width: 1280, height: 832 });
});

test("a window that fills the work area with no saved bounds is centered at the default size", () => {
  const win = macFrameless({ ...AREA });
  assert.strictEqual(toggleMaximize(win, AREA), "restored");
  assert.deepStrictEqual(win.bounds, { x: 320, y: 94, width: 1280, height: 832 });
});

test("on a display smaller than the default size, restore still shrinks the window", () => {
  const small = { x: 0, y: 25, width: 1024, height: 677 };
  const win = macFrameless({ ...small });
  assert.strictEqual(toggleMaximize(win, small), "restored");
  assert.deepStrictEqual(win.bounds, { x: 51, y: 59, width: 922, height: 609 });
});

test("uses the system's own unmaximize where isMaximized() works", () => {
  const before = { x: 10, y: 40, width: 1000, height: 700 };
  const win = {
    max: false, bounds: before,
    getBounds() { return this.max ? { ...AREA } : { ...this.bounds }; },
    isMaximized() { return this.max; },
    maximize() { this.max = true; },
    unmaximize() { this.max = false; },
    setBounds() { throw new Error("setBounds not expected"); },
  };
  assert.strictEqual(toggleMaximize(win, AREA), "maximized");
  assert.strictEqual(toggleMaximize(win, AREA), "restored");
  assert.deepStrictEqual(win.getBounds(), before);
});

test("reports the state on each change and after every page load, not on every resize", () => {
  const win = Object.assign(new EventEmitter(), macFrameless({ x: 320, y: 60, width: 1280, height: 832 }));
  win.isDestroyed = () => false;
  win.webContents = new EventEmitter();
  const sent = [];
  const stop = reportMaximized(win, () => AREA, (state) => sent.push(state));
  win.webContents.emit("did-finish-load");
  toggleMaximize(win, AREA);
  win.emit("resize");
  win.emit("resize");
  toggleMaximize(win, AREA);
  win.emit("resize");
  win.webContents.emit("did-finish-load");
  assert.deepStrictEqual(sent, [false, true, false, false]);
  stop();
  win.emit("maximize");
  assert.strictEqual(win.listenerCount("resize"), 0);
});

test("macOS keeps the system's window buttons; the other systems get a frameless window", () => {
  assert.deepStrictEqual(titleBarOptions("darwin"), { titleBarStyle: "hidden", trafficLightPosition: { x: 12, y: 12 } });
  for (const platform of ["linux", "win32"]) assert.deepStrictEqual(titleBarOptions(platform), { frame: false });
  assert.deepStrictEqual(["darwin", "linux", "win32"].map(hasNativeButtons), [true, false, false]);
});

test("reports full screen on entering and leaving it, and after a page load", () => {
  const win = Object.assign(new EventEmitter(), { full: false, isFullScreen() { return this.full; }, isDestroyed: () => false, webContents: new EventEmitter() });
  const sent = [];
  const stop = reportFullScreen(win, (state) => sent.push(state));
  win.full = true; win.emit("enter-full-screen");
  win.webContents.emit("did-finish-load");
  win.full = false; win.emit("leave-full-screen");
  assert.deepStrictEqual(sent, [true, true, false]);
  stop();
  assert.strictEqual(win.listenerCount("enter-full-screen"), 0);
});

test("the title bar's IPC acts only for an allowed sender and an open window", async () => {
  const on = new Map(), handle = new Map();
  const ipcMain = { on: (name, fn) => on.set(name, fn), handle: (name, fn) => handle.set(name, fn) };
  const calls = [];
  const win = { minimize: () => calls.push("minimize"), close: () => calls.push("close"), isFullScreen: () => true, isMaximized: () => true, getBounds: () => ({ ...AREA }) };
  let open = win;
  const glass = { get: () => "thin", set: (w, mode) => { calls.push(["glass", w === win, mode]); return { ok: true, mode }; } };
  registerWindowIpc(ipcMain, { allowed: (event) => event.trusted === true, current: () => open, workAreaOf: () => AREA, glass });
  on.get("win:minimize")({ trusted: false });
  assert.strictEqual(handle.get("win:is-fullscreen")({ trusted: false }), false);
  assert.strictEqual(handle.get("win:is-maximized")({ trusted: false }), false);
  assert.strictEqual(handle.get("win:glass-get")({ trusted: false }), "off");
  assert.deepStrictEqual(handle.get("win:glass-set")({ trusted: false }, "thin"), { ok: false, mode: "off" });
  assert.deepStrictEqual(calls, []);
  on.get("win:minimize")({ trusted: true });
  on.get("win:close")({ trusted: true });
  assert.strictEqual(handle.get("win:is-fullscreen")({ trusted: true }), true);
  assert.strictEqual(handle.get("win:is-maximized")({ trusted: true }), true);
  assert.deepStrictEqual(calls, ["minimize", "close"]);
  assert.strictEqual(handle.get("win:glass-get")({ trusted: true }), "thin");
  assert.deepStrictEqual(handle.get("win:glass-set")({ trusted: true }, "thin"), { ok: true, mode: "thin" });
  assert.deepStrictEqual(calls.pop(), ["glass", true, "thin"]);
  open = null;
  on.get("win:close")({ trusted: true });
  assert.strictEqual(handle.get("win:is-fullscreen")({ trusted: true }), false);
  assert.deepStrictEqual(handle.get("win:glass-set")({ trusted: true }, "thin"), { ok: false, mode: "off" });
  assert.deepStrictEqual(calls, ["minimize", "close"]);
  assert.deepStrictEqual([...on.keys(), ...handle.keys()], ["win:minimize", "win:toggle-maximize", "win:close", "win:place-buttons", "win:is-maximized", "win:is-fullscreen", "win:glass-get", "win:glass-set"]);
});

test("the system's buttons are centered in the bar at any height, and a bad height moves nothing", () => {
  assert.deepStrictEqual(buttonPosition(40), { x: 12, y: 12 });
  assert.deepStrictEqual(buttonPosition(49), { x: 12, y: 17 });
  assert.deepStrictEqual(buttonPosition(36 * 0.5), { x: 12, y: 1 });
  assert.deepStrictEqual(buttonPosition(8), { x: 12, y: 0 });
  for (const bad of [0, -4, NaN, Infinity, 401, "40", undefined]) assert.strictEqual(buttonPosition(bad), null);
});

test("placing the buttons acts only for an allowed sender and a valid height", () => {
  const on = new Map();
  const placed = [];
  const win = { setWindowButtonPosition: (at) => placed.push(at) };
  registerWindowIpc({ on: (name, fn) => on.set(name, fn), handle: () => {} }, { allowed: (event) => event.trusted === true, current: () => win, workAreaOf: () => AREA });
  on.get("win:place-buttons")({ trusted: false }, 48);
  on.get("win:place-buttons")({ trusted: true }, "48");
  on.get("win:place-buttons")({ trusted: true }, 48);
  assert.deepStrictEqual(placed, [{ x: 12, y: 16 }]);
});
