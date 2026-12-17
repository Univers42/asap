"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");

const load = () => import("../native/macDockAlign.mjs");

function fakeTimers() {
  let now = 0;
  let seq = 0;
  const due = new Map();
  return {
    setTimeout: (fn, ms) => { due.set(++seq, { at: now + ms, fn }); return seq; },
    clearTimeout: (id) => due.delete(id),
    async advance(ms) {
      now += ms;
      for (const [id, job] of [...due].sort((a, b) => a[1].at - b[1].at)) {
        if (job.at <= now) { due.delete(id); job.fn(); }
      }
      await new Promise((resolve) => setImmediate(resolve));
    },
    count: () => due.size,
  };
}

test("isAligned compares the position within 1 pt and ignores the size", async () => {
  const { isAligned } = await load();
  assert.equal(isAligned({ x: 10, y: 20, w: 5, h: 5 }, { x: 11, y: 19 }), true);
  assert.equal(isAligned({ x: 10, y: 20 }, { x: 12, y: 20 }), false);
  assert.equal(isAligned(null, { x: 0, y: 0 }), false);
});

test("MD20: checked 500 ms after the last move only; aligned resets the misses", async () => {
  const { createAlignWatch } = await load();
  const timers = fakeTimers();
  const answers = [false, false, true, false, false, false];
  const results = [];
  let checks = 0;
  const watch = createAlignWatch({ timers, check: async () => answers[checks++], onResult: (r) => results.push(r) });
  watch.moved();
  await timers.advance(400);
  watch.moved();
  await timers.advance(400);
  assert.equal(checks, 0, "a move restarts the wait");
  await timers.advance(100);
  assert.equal(checks, 1);
  for (let i = 0; i < 5; i += 1) { watch.moved(); await timers.advance(500); }
  assert.deepEqual(results, ["redock", "redock", "aligned", "redock", "redock", "undock"]);
  assert.equal(timers.count(), 0, "no timer once idle");
});

test("a failed check is a miss; stop drops the wait and an answer already on its way", async () => {
  const { createAlignWatch } = await load();
  const timers = fakeTimers();
  const results = [];
  let release;
  const watch = createAlignWatch({ timers, check: () => new Promise((resolve) => { release = resolve; }), onResult: (r) => results.push(r) });
  watch.moved();
  await timers.advance(500);
  watch.stop();
  release(true);
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(results, []);
  const failing = createAlignWatch({ timers, check: async () => { throw new Error("dead"); }, onResult: (r) => results.push(r) });
  failing.moved();
  await timers.advance(500);
  assert.deepEqual(results, ["redock"]);
  watch.moved();
  watch.stop();
  assert.equal(watch.pending(), false);
  assert.equal(timers.count(), 0);
});
