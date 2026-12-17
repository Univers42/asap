"use strict";

// The settle watch and the order rule (S10 MD5, MD6, MD14): the host goes directly below the
// program, the desktop is the fallback, a second failure undocks, one watch at a time, and no
// timer exists once the watch closes.

const { describe, it } = require("node:test");
const assert = require("node:assert/strict");

const load = () => import("../native/macSettleWatch.mjs");
const flush = () => new Promise((resolve) => setImmediate(resolve));

function clock() {
  let t = 0;
  let next = 1;
  const due = new Map();
  return {
    now: () => t,
    setTimeout(fn, ms) { const id = next++; due.set(id, { at: t + ms, fn }); return id; },
    clearTimeout(id) { due.delete(id); },
    async advance(ms) {
      const end = t + ms;
      for (;;) {
        const first = [...due].sort((a, b) => a[1].at - b[1].at)[0];
        if (!first || first[1].at > end) break;
        due.delete(first[0]);
        t = first[1].at;
        first[1].fn();
        await flush();
      }
      t = end;
    },
    pending: () => due.size,
  };
}

describe("orderTarget", () => {
  it("orders above the window below the program, else above the desktop (MD5, MD6)", async () => {
    const { orderTarget } = await load();
    assert.deepEqual(orderTarget({ prog: true, host: true, hostAbove: true, below: 77, desktop: 3 }), { action: "order", target: 77 });
    assert.deepEqual(orderTarget({ prog: true, host: true, hostAbove: true, below: 0, desktop: 3 }), { action: "order", target: 3 });
    assert.deepEqual(orderTarget({ prog: true, host: true, hostAbove: true, below: 0, desktop: 0 }), { action: "relist" });
  });
  it("does nothing while the host is already below", async () => {
    const { orderTarget } = await load();
    assert.deepEqual(orderTarget({ prog: true, host: true, hostAbove: false, below: 77, desktop: 3 }), { action: "none" });
    assert.deepEqual(orderTarget({ prog: false, host: true, hostAbove: false, below: 0, desktop: 3 }), { action: "none" });
  });
  it("reports a host on another Space (MD14) and re-lists an error", async () => {
    const { orderTarget } = await load();
    assert.deepEqual(orderTarget({ prog: true, host: false, hostAbove: false, below: 0, desktop: 3 }), { action: "host_away" });
    assert.deepEqual(orderTarget({ err: "bad_number" }), { action: "relist" });
  });
});

describe("orderOnce", () => {
  const above = { prog: true, host: true, hostAbove: true, below: 77, desktop: 3 };
  it("moves the host above B once", async () => {
    const { orderOnce } = await load();
    const moved = [];
    const r = await orderOnce({ request: async () => above, moveAbove: (id) => moved.push(id), progN: 5, hostN: 9 });
    assert.equal(r, "ok");
    assert.deepEqual(moved, ["window:77:0"]);
  });
  it("re-lists once after a thrown moveAbove, then undocks (MD5, MD6)", async () => {
    const { orderOnce } = await load();
    const asked = [];
    const r = await orderOnce({ request: async (c, a) => { asked.push([c, ...a]); return above; }, moveAbove: () => { throw new Error("gone"); }, progN: 5, hostN: 9 });
    assert.equal(r, "undock");
    assert.deepEqual(asked, [["order", 5, 9], ["order", 5, 9]]);
  });
  it("succeeds on the re-list when B came back", async () => {
    const { orderOnce } = await load();
    const replies = [{ ...above, below: 0, desktop: 0 }, above];
    const r = await orderOnce({ request: async () => replies.shift(), moveAbove: () => {}, progN: 5, hostN: 9 });
    assert.equal(r, "ok");
  });
  it("answers dead when the helper is gone and host_away for another Space", async () => {
    const { orderOnce } = await load();
    assert.equal(await orderOnce({ request: async () => { throw new Error("dead"); }, moveAbove: () => {}, progN: 5, hostN: 9 }), "dead");
    assert.equal(await orderOnce({ request: async () => ({ ...above, host: false }), moveAbove: assert.fail, progN: 5, hostN: 9 }), "host_away");
  });
});

describe("createSettleWatch", () => {
  it("re-lists every 8 ms for 300 ms, then holds no timer", async () => {
    const { createSettleWatch } = await load();
    const c = clock();
    let steps = 0;
    const w = createSettleWatch({ step: async () => { steps++; }, timers: c, now: c.now });
    assert.equal(c.pending(), 0);
    w.trigger();
    await flush();
    assert.equal(w.isOpen(), true);
    await c.advance(400);
    assert.equal(steps, 1 + Math.floor((300 - 1) / 8));
    assert.equal(w.isOpen(), false);
    assert.equal(c.pending(), 0);
  });
  it("a trigger during a watch extends it and never opens a second", async () => {
    const { createSettleWatch } = await load();
    const c = clock();
    let steps = 0;
    const w = createSettleWatch({ step: async () => { steps++; }, timers: c, now: c.now });
    w.trigger();
    await flush();
    await c.advance(200);
    w.trigger();
    w.trigger();
    assert.equal(c.pending(), 1);
    await c.advance(290);
    assert.equal(w.isOpen(), true);
    await c.advance(20);
    assert.equal(w.isOpen(), false);
    assert.equal(c.pending(), 0);
    assert.ok(steps <= Math.ceil(500 / 8) + 1);
  });
  it("stop clears the timer at once", async () => {
    const { createSettleWatch } = await load();
    const c = clock();
    const w = createSettleWatch({ step: async () => {}, timers: c, now: c.now });
    w.trigger();
    await flush();
    w.stop();
    assert.equal(c.pending(), 0);
    assert.equal(w.isOpen(), false);
  });
});
