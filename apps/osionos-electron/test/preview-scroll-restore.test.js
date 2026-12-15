"use strict";
// ADR 0112 HL10 on a slow machine: the in-page restore keeps trying while the page grows, for a
// bounded time, and gives up the moment the reader scrolls or types.
const test = require("node:test");
const assert = require("node:assert/strict");
const vm = require("node:vm");
const { RESTORE_SOURCE, RESTORE_MS } = require("../desktop-preview-scroll.js");

// A page whose scrollable height is set by the test; scrollTop clamps to it as a browser's does.
function page(height) {
  const timers = [];
  const listeners = new Map();
  const observers = [];
  const box = { height, top: 0, left: 0 };
  const scroller = {
    get scrollTop() { return box.top; }, set scrollTop(v) { box.top = Math.min(v, box.height); },
    get scrollLeft() { return box.left; }, set scrollLeft(v) { box.left = Math.min(v, 0); },
  };
  class ResizeObserver {
    constructor(callback) { this.callback = callback; this.on = false; observers.push(this); }
    observe() { this.on = true; }
    disconnect() { this.on = false; }
  }
  const context = vm.createContext({
    document: { scrollingElement: scroller, documentElement: {} },
    ResizeObserver,
    setTimeout: (fn, ms) => { timers.push({ fn, ms }); return timers.length; },
    clearTimeout: (id) => { if (timers[id - 1]) timers[id - 1].fn = null; },
    addEventListener: (name, fn) => listeners.set(name, fn),
    removeEventListener: (name) => listeners.delete(name),
  });
  const grow = (to) => { box.height = to; for (const o of observers) if (o.on) o.callback(); };
  const run = (x, y) => vm.runInContext(`${RESTORE_SOURCE}(${x},${y})`, context);
  const expire = () => { for (const t of timers) if (t.fn) t.fn(); };
  return { box, grow, run, expire, timers, listeners, observers };
}

test("HL10: a page that grows in steps still lands on the old position", () => {
  const p = page(100);
  assert.equal(p.run(0, 1500), false);
  p.grow(800);
  assert.equal(p.box.top, 800);
  p.grow(6000);
  assert.equal(p.box.top, 1500);
  assert.ok(p.observers.every((o) => !o.on), "done once it lands");
});

test("HL10: the reader's own scroll or key ends the restore", () => {
  for (const input of ["wheel", "keydown", "pointerdown", "touchstart"]) {
    const p = page(100);
    p.run(0, 1500);
    p.listeners.get(input)();
    p.grow(6000);
    assert.equal(p.box.top, 100, input);
    assert.equal(p.listeners.size, 0, `${input}: listeners removed`);
  }
});

test("HL10: the restore gives up after its bound and leaves nothing behind", () => {
  const p = page(100);
  p.run(0, 1500);
  assert.equal(p.timers[0].ms, RESTORE_MS);
  assert.ok(RESTORE_MS >= 3000, "slow machines get seconds, not one tick");
  p.expire();
  p.grow(6000);
  assert.equal(p.box.top, 100);
  assert.equal(p.listeners.size, 0);
});

test("HL10: a page already long enough is restored at once with nothing left watching", () => {
  const p = page(6000);
  assert.equal(p.run(0, 1500), true);
  assert.equal(p.box.top, 1500);
  assert.equal(p.observers.length, 0);
});
