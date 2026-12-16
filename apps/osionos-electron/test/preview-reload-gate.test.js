"use strict";
// ADR 0112 HL6: main paces live reloads per token, local and machine alike: one in flight, at most one
// trailing, and at least 300 ms between starts, whatever the renderer sends.
const test = require("node:test");
const assert = require("node:assert/strict");
const { createReloadGate } = require("../desktop-preview-reload.js");
const { createFakeClock } = require("./support/fake-clock");

function paced(runMs = 50) {
  const clock = createFakeClock(0);
  const gate = createReloadGate({ timers: clock, now: clock.now });
  const starts = [];
  const run = (label) => () => { starts.push({ at: clock.now(), label }); return new Promise((resolve) => clock.setTimeout(resolve, runMs)); };
  return { clock, gate, starts, run };
}

test("HL6: 100 requests in 1 s start at most 4 reloads in that second, the last one trailing after", async () => {
  const w = paced();
  for (let i = 0; i < 100; i += 1) {
    w.gate.request("t", w.run(i));
    await w.clock.advance(10);
  }
  assert.ok(w.starts.filter((s) => s.at < 1000).length <= 4, JSON.stringify(w.starts));
  await w.clock.advance(2000);
  assert.ok(w.starts.length <= 5);
  assert.equal(w.starts.at(-1).label, 99, "the last request is the one that ran last");
  for (let i = 1; i < w.starts.length; i += 1) assert.ok(w.starts[i].at - w.starts[i - 1].at >= 300);
});

test("HL6: a reload slower than the gap is never overlapped; one trailing run follows it", async () => {
  const w = paced(2000);
  w.gate.request("t", w.run("a"));
  await w.clock.advance(500);
  w.gate.request("t", w.run("b"));
  w.gate.request("t", w.run("c"));
  await w.clock.advance(1000);
  assert.deepEqual(w.starts.map((s) => s.label), ["a"], "a is still in flight");
  await w.clock.advance(5000);
  assert.deepEqual(w.starts.map((s) => s.label), ["a", "c"]);
  assert.equal(w.starts[1].at, 2000);
});

test("HL6: tokens are paced apart; drop() cancels a waiting trailing run", async () => {
  const w = paced();
  w.gate.request("t", w.run("t1"));
  w.gate.request("u", w.run("u1"));
  w.gate.request("t", w.run("t2"));
  await w.clock.advance(100);
  w.gate.drop("t");
  await w.clock.advance(1000);
  assert.deepEqual(w.starts.map((s) => s.label), ["t1", "u1"]);
});

test("HL6: a failing reload frees the slot for the next one", async () => {
  const clock = createFakeClock(0);
  const gate = createReloadGate({ timers: clock, now: clock.now, report: () => {} });
  const ran = [];
  gate.request("t", () => { ran.push(1); throw new Error("view gone"); });
  await clock.advance(400);
  gate.request("t", () => { ran.push(2); });
  await clock.advance(10);
  assert.deepEqual(ran, [1, 2]);
});
