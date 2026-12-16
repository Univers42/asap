"use strict";

const { test, before } = require("node:test");
const assert = require("node:assert/strict");

let createHealthScheduler;
before(async () => {
  ({ createHealthScheduler } = await import("../native/healthSchedule.mjs"));
});

function fixture(probe, random = () => 0, options = {}) {
  let time = 0;
  let arms = 0;
  const timers = new Map();
  const results = [];
  const scheduler = createHealthScheduler({
    ...options, probe, random, now: () => time,
    onResult: (key, result) => results.push({ key, ...result }),
    setTimer(fn, ms) {
      assert.equal(timers.size, 0);
      timers.set(++arms, { fn, due: time + ms });
      return arms;
    },
    clearTimer: (id) => timers.delete(id),
  });

  async function advance(ms) {
    const end = time + ms;
    for (;;) {
      await new Promise(setImmediate);
      const next = timers.values().next().value;
      if (!next || next.due > end) break;
      timers.clear();
      time = next.due;
      next.fn();
    }
    time = end;
  }

  return { ...scheduler, advance, results, timers, arms: () => arms, now: () => time };
}

test("one timer for 1000 keys, duplicate tracking and arbitrary removals", async () => {
  const s = fixture(async () => true);
  for (let i = 0; i < 1000; i++) s.track(String(i));
  s.track("0");
  assert.equal(s.size(), 1000);
  assert.equal(s.arms(), 1);
  for (let i = 0; i < 999; i++) s.untrack(String(i));
  assert.equal(s.arms(), 1);
  await s.advance(0);
  assert.deepEqual(s.results.map((r) => r.key), ["999"]);
  s.untrack("999");
  assert.equal(s.timers.size, 0);
});

test("only two slots, even with multiple pending keys", async () => {
  const pending = [];
  const s = fixture(() => new Promise((resolve) => pending.push(resolve)));
  for (const key of "abcd") s.track(key);
  await s.advance(0);
  assert.equal(pending.length, 2);
  pending.shift()(true);
  await s.advance(0);
  assert.equal(pending.length, 2);
  assert.equal(s.results.length, 1);
});

test("minimum interval survives untrack and track", async () => {
  const s = fixture(async () => true);
  s.track("a");
  await s.advance(1);
  s.untrack("a");
  s.track("a");
  await s.advance(59_998);
  assert.equal(s.results.length, 1);
  await s.advance(1);
  assert.equal(s.results.length, 2);
});

test("renewing a cooldown leaves other expired keys immediately eligible", async () => {
  const s = fixture(async () => true);
  s.track("a");
  await s.advance(10_000);
  s.track("b");
  await s.advance(50_000);
  assert.deepEqual(s.results.map((r) => r.key), ["a", "b", "a"]);
  s.untrack("a");
  s.untrack("b");
  await s.advance(60_001);
  s.track("c");
  await s.advance(0);
  s.track("b");
  await s.advance(0);
  assert.deepEqual(s.results.slice(3).map((r) => r.key), ["c", "b"]);
});

test("timeout aborts and counts once even if the probe resolves later", async () => {
  let signal, resolve;
  const s = fixture((key, received) => {
    signal = received;
    return new Promise((done) => { resolve = done; });
  });
  s.track("a");
  await s.advance(4999);
  assert.equal(signal.aborted, false);
  await s.advance(1);
  assert.equal(signal.aborted, true);
  assert.equal(s.results[0].failures, 1);
  assert.equal(s.results[0].latencyMs, 5000);
  resolve(true);
  await s.advance(0);
  assert.equal(s.results.length, 1);
});

test("full jitter follows exponential backoff and caps before sampling", async () => {
  const starts = [];
  const s = fixture(async () => {
    starts.push(s.now());
    throw new Error();
  }, () => 0.999);
  s.track("a");
  await s.advance(3_000_000);
  const gaps = starts.slice(1).map((time, i) => time - starts[i]);
  assert.deepEqual(gaps, [119880, 239760, 479520, 899100, 899100]);
  assert.ok(gaps.every((ms) => ms >= 60_000 && ms <= 900_000));
});

test("an address never seen answering is down at its first miss; one seen answering needs three", async () => {
  const detail = { ok: true };
  const answers = [false, detail, false, Promise.reject.bind(Promise), null, detail];
  const s = fixture(() => {
    const answer = answers.shift();
    if (answer === null) throw new Error();
    return typeof answer === "function" ? answer() : answer;
  });
  s.track("a");
  assert.equal(s.stateOf("a"), "unknown");
  await s.advance(300_000);
  assert.deepEqual(s.results.map((r) => r.state), ["down", "up", "up", "up", "down", "up"]);
  assert.deepEqual(s.results.map((r) => r.failures), [1, 0, 1, 2, 3, 0]);
  assert.equal(s.results[1].detail, detail);
  assert.equal(s.stateOf("a"), "up");
});

test("untrack discards an in-flight answer even after tracking the same key again", async () => {
  let resolve;
  const s = fixture(() => new Promise((done) => { resolve = done; }));
  s.track("a");
  await s.advance(0);
  s.untrack("a");
  assert.equal(s.size(), 0);
  s.track("a");
  resolve(true);
  await s.advance(0);
  assert.equal(s.results.length, 0);
  assert.equal(s.stateOf("a"), "unknown");
});

test("pause accepts outstanding answers but holds overdue work until resume", async () => {
  let resolve;
  const s = fixture(() => new Promise((done) => { resolve = done; }));
  s.track("a");
  await s.advance(0);
  s.pause();
  resolve(true);
  await s.advance(120_000);
  assert.equal(s.results.length, 1);
  assert.equal(s.timers.size, 0);
  s.resume();
  await s.advance(0);
  resolve(true);
  await s.advance(0);
  assert.equal(s.results.length, 2);
});

test("keys that share one address are sent to it one per interval, and another address does not wait", async () => {
  const started = [];
  const s = fixture(async (key) => { started.push([s.now(), key]); return true; }, () => 0, { addressOf: (key) => key.split("/")[0] });
  for (const key of ["a/1", "a/2", "a/3", "b/1"]) s.track(key);
  await s.advance(0);
  assert.deepEqual(started, [[0, "a/1"], [0, "b/1"]]);
  await s.advance(180_000);
  const toA = started.filter(([, key]) => key.startsWith("a/"));
  // One request to address a per 60 s, whichever of its three keys is due.
  assert.deepEqual(toA.map(([at]) => at), [0, 60_000, 120_000, 180_000]);
  assert.deepEqual(new Set(toA.slice(0, 3).map(([, key]) => key)), new Set(["a/1", "a/2", "a/3"]));
  assert.deepEqual(started.filter(([, key]) => key === "b/1").map(([at]) => at), [0, 60_000, 120_000, 180_000]);
});
