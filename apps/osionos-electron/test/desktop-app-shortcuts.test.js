"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const { setImmediate: tick } = require("node:timers/promises");
const { createAppShortcuts } = require("../desktop-app-shortcuts");

function setup() {
  const app = new EventEmitter();
  let focused = null;
  const active = new Map();
  const calls = [];
  const globalShortcut = {
    register(key, handler) {
      calls.push(["register", key]);
      if (active.has(key)) return false;
      active.set(key, handler);
      return true;
    },
    unregister(key) {
      calls.push(["unregister", key]);
      active.delete(key);
    },
  };
  const BrowserWindow = { getFocusedWindow: () => focused };
  return {
    shortcuts: createAppShortcuts({ app, globalShortcut, BrowserWindow }),
    active, calls,
    focus() {
      focused = {};
      app.emit("browser-window-focus", {}, focused);
    },
    blur() {
      focused = null;
      app.emit("browser-window-blur");
    },
  };
}

test("focus claims all shortcuts until the tick after leaving ASAP", async () => {
  const { shortcuts, active, focus, blur, calls } = setup();
  shortcuts.set("S", () => {});
  shortcuts.set("R", () => {});
  assert.deepEqual(calls, []);
  focus();
  assert.deepEqual([...active.keys()], ["S", "R"]);
  blur();
  assert.equal(active.size, 2);
  await tick();
  assert.equal(active.size, 0);
  focus();
  assert.equal(active.size, 2);
});

test("switching ASAP windows keeps the same registration", async () => {
  const { shortcuts, active, focus, blur, calls } = setup();
  shortcuts.set("D", () => {});
  focus();
  blur();
  focus();
  await tick();
  assert.deepEqual(calls, [["register", "D"]]);
  assert.ok(active.has("D"));
});

test("set replaces the focused handler and remembers it across focus changes", async () => {
  const { shortcuts, active, focus, blur } = setup();
  focus();
  shortcuts.set("R", () => "first");
  assert.equal(active.get("R")(), "first");
  shortcuts.set("R", () => "second");
  assert.equal(active.get("R")(), "second");
  blur();
  await tick();
  focus();
  assert.equal(active.get("R")(), "second");
});

test("dispose releases only successful registrations and stops listening", async () => {
  const { shortcuts, active, focus, blur, calls } = setup();
  const other = () => {};
  active.set("S", other);
  shortcuts.set("S", () => {});
  shortcuts.set("D", () => {});
  focus();
  blur();
  shortcuts.dispose();
  await tick();
  focus();
  assert.deepEqual([...active], [["S", other]]);
  assert.deepEqual(calls, [["register", "S"], ["register", "D"], ["unregister", "D"]]);
});
