"use strict";
const test = require("node:test");
const assert = require("node:assert");
const { EventEmitter } = require("node:events");
const { toggleMaximize, reportMaximized } = require("../desktop-window");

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
