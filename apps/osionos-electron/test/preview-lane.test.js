"use strict";
// ADR 0113 BF34, BF40: one FIFO preview lane per machine. A lane runs one task at a time, so machine
// previews never hold more than one of the link's limiter slots; past 32 waiting it answers full.
const test = require("node:test");
const assert = require("node:assert/strict");

const lanes = async (options) => (await import("../native/previewLane.mjs")).createPreviewLanes(options);
const gate = () => { let open; const shut = new Promise((resolve) => { open = resolve; }); return { shut, open }; };

test("tasks on one machine run one at a time, in arrival order", async () => {
  const { inLane } = await lanes();
  const order = [];
  let live = 0;
  let peak = 0;
  const task = (name) => async () => {
    live += 1; peak = Math.max(peak, live);
    await new Promise((resolve) => setImmediate(resolve));
    order.push(name); live -= 1;
    return name;
  };
  const answers = await Promise.all(["a", "b", "c"].map((name) => inLane("m1", task(name))));
  assert.deepEqual(answers, ["a", "b", "c"]);
  assert.deepEqual(order, ["a", "b", "c"]);
  assert.equal(peak, 1);
});

test("two machines do not wait on each other", async () => {
  const { inLane } = await lanes();
  const held = gate();
  const first = inLane("m1", () => held.shut);
  assert.equal(await inLane("m2", async () => "free"), "free");
  held.open("done");
  assert.equal(await first, "done");
});

test("a failed task frees the lane for the next", async () => {
  const { inLane } = await lanes();
  await assert.rejects(inLane("m1", async () => { throw new Error("boom"); }), /boom/u);
  assert.equal(await inLane("m1", async () => "next"), "next");
});

test("past maxWaiting the lane answers full without running the task", async () => {
  const { inLane, isLaneFull } = await lanes({ maxWaiting: 2 });
  const held = gate();
  const running = inLane("m1", () => held.shut);
  const queued = [inLane("m1", async () => 1), inLane("m1", async () => 2)];
  let ran = false;
  const error = await inLane("m1", async () => { ran = true; }).catch((caught) => caught);
  assert.equal(isLaneFull(error), true);
  assert.equal(ran, false);
  held.open(0);
  assert.deepEqual(await Promise.all([running, ...queued]), [0, 1, 2]);
});

test("a queued task whose owner died is skipped as cancelled and never runs (BF40)", async () => {
  const { inLane, isCancelled } = await lanes({ maxWaiting: 1 });
  const held = gate();
  const running = inLane("m1", () => held.shut);
  let dead = false;
  let ran = false;
  const doomed = inLane("m1", async () => { ran = true; }, { dead: () => dead });
  dead = true;
  // The dead one is pruned at enqueue, so this one fits under maxWaiting 1.
  const next = inLane("m1", async () => "next");
  held.open("first");
  assert.equal(isCancelled(await doomed.catch((caught) => caught)), true);
  assert.equal(ran, false);
  assert.deepEqual(await Promise.all([running, next]), ["first", "next"]);
});
