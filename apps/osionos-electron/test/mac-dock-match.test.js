"use strict";

// The docked-window match (S10 MD8, MD10): reads at 30, 60 and 120 ms, never earlier; exactly
// one standard window whose frame names one window-server entry; a second window or an
// ambiguous frame leaves the program undocked.

const { describe, it } = require("node:test");
const assert = require("node:assert/strict");

const load = () => import("../native/macDockMatch.mjs");
const frame = { x: 10, y: 20, w: 300, h: 200 };
const win = (i, extra = {}) => ({ i, std: true, frame, n: 900 + i, why: "ok", ...extra });

function rig(replies) {
  const calls = [];
  const waits = [];
  return {
    calls,
    waits,
    request: async (command, args) => {
      calls.push([command, ...args]);
      if (command === "bind") return { frame };
      const next = replies.shift();
      if (next instanceof Error) throw next;
      return next;
    },
    wait: async (ms) => { waits.push(ms); },
  };
}

describe("judgeWindows", () => {
  it("keeps exactly one standard window with one entry", async () => {
    const { judgeWindows } = await load();
    assert.deepEqual(judgeWindows({ wins: [win(0), { i: 1, std: false, frame, n: 0, why: "none" }] }), { why: "ok", win: win(0), key: "0:900:10:20:300:200:1" });
  });
  it("refuses two standard windows, an ambiguous one and a helper error", async () => {
    const { judgeWindows } = await load();
    assert.equal(judgeWindows({ wins: [win(0), win(1)] }).why, "two_windows");
    assert.equal(judgeWindows({ wins: [win(0, { why: "ambiguous", n: 0 })] }).why, "ambiguous");
    assert.equal(judgeWindows({ wins: [] }).why, "none");
    assert.equal(judgeWindows({ err: "no_ax" }).why, "no_ax");
    assert.equal(judgeWindows({ err: "not_ready" }).why, "not_ready");
    assert.equal(judgeWindows({ err: "not_trusted" }).why, "not_trusted");
  });
});

describe("matchWindow", () => {
  it("first reads at 30 ms and binds the window it found (MD8)", async () => {
    const { matchWindow } = await load();
    const r = rig([{ wins: [win(0)] }, { wins: [win(0)] }]);
    const got = await matchWindow({ request: r.request, pid: 42, wait: r.wait });
    assert.deepEqual(got, { ok: true, index: 0, n: 900, frame });
    assert.deepEqual(r.waits, [30, 100], "MDR2: bound only after a second, unchanged read 100 ms later");
    assert.deepEqual(r.calls, [["windows", 42], ["windows", 42], ["bind", 42, 0]]);
  });
  it("retries at 60 and 120 ms, then leaves it undocked", async () => {
    const { matchWindow } = await load();
    const r = rig([{ wins: [] }, { wins: [win(0, { why: "none", n: 0 })] }, { wins: [] }]);
    const got = await matchWindow({ request: r.request, pid: 42, wait: r.wait });
    assert.deepEqual(got, { ok: false, why: "none" });
    assert.deepEqual(r.waits, [30, 30, 60]);
    assert.equal(r.calls.filter(([c]) => c === "bind").length, 0);
  });
  it("binds on a retry", async () => {
    const { matchWindow } = await load();
    const r = rig([{ wins: [] }, { wins: [win(2)] }, { wins: [win(2)] }]);
    assert.deepEqual(await matchWindow({ request: r.request, pid: 42, wait: r.wait }), { ok: true, index: 2, n: 902, frame });
  });
  it("stops at once on two windows, ambiguous, a refused trust, an AX error or a dead helper (MD10)", async () => {
    const { matchWindow, AFTER_LAUNCH } = await load();
    for (const [reply, want] of [[{ wins: [win(0), win(1)] }, { why: "two_windows" }], [{ wins: [win(0, { why: "ambiguous" })] }, { why: "ambiguous" }], [{ err: "not_trusted", code: -25211 }, { why: "not_trusted", code: -25211 }], [{ err: "no_ax", code: -25200 }, { why: "no_ax", code: -25200 }], [new Error("dead"), { why: "dead" }]]) {
      const r = rig([reply]);
      assert.deepEqual(await matchWindow({ request: r.request, pid: 42, wait: r.wait, then: AFTER_LAUNCH }), { ok: false, ...want }, "MDR5: the raw AX code travels with the refusal");
      assert.equal(r.calls.length, 1);
    }
  });
  it("after a launch, keeps reading every 100 ms while the program is still starting, then binds", async () => {
    const { matchWindow, AFTER_LAUNCH } = await load();
    const starting = { err: "not_ready" };
    const r = rig([starting, starting, starting, { wins: [] }, starting, { wins: [win(1)] }, { wins: [win(1)] }]);
    const got = await matchWindow({ request: r.request, pid: 42, wait: r.wait, then: AFTER_LAUNCH });
    assert.deepEqual(got, { ok: true, index: 1, n: 901, frame });
    assert.deepEqual(r.waits, [30, 30, 60, 100, 100, 100, 100]);
  });
  it("after a launch, gives up when no window came by the deadline", async () => {
    const { matchWindow, AFTER_LAUNCH } = await load();
    const r = rig(Array.from({ length: 500 }, () => ({ wins: [] })));
    const got = await matchWindow({ request: r.request, pid: 42, wait: r.wait, then: AFTER_LAUNCH });
    assert.deepEqual(got, { ok: false, why: "none" });
    assert.equal(r.waits.reduce((a, b) => a + b, 0), AFTER_LAUNCH.untilMs);
    assert.ok(r.waits.every((ms) => ms > 0 && ms <= AFTER_LAUNCH.everyMs));
  });
  it("without a launch schedule, a program still starting at 120 ms is left undocked", async () => {
    const { matchWindow } = await load();
    const r = rig([{ err: "not_ready" }, { err: "not_ready" }, { err: "not_ready" }]);
    assert.deepEqual(await matchWindow({ request: r.request, pid: 42, wait: r.wait }), { ok: false, why: "not_ready" });
    assert.deepEqual(r.waits, [30, 30, 60]);
  });
  it("MDR2 a window that changes between the two reads starts the pair again", async () => {
    const { matchWindow, AFTER_LAUNCH } = await load();
    const moved = { ...frame, x: 99 };
    const r = rig([{ wins: [win(0)] }, { wins: [win(0, { frame: moved })] }, { wins: [win(0, { frame: moved })] }]);
    assert.deepEqual(await matchWindow({ request: r.request, pid: 42, wait: r.wait, then: AFTER_LAUNCH }), { ok: true, index: 0, n: 900, frame });
    assert.deepEqual(r.waits, [30, 100, 100]);
  });
  it("MDR2 a window that shows once and goes (a flash) is never bound", async () => {
    const { matchWindow, AFTER_LAUNCH } = await load();
    const r = rig([{ wins: [win(0)] }, ...Array.from({ length: 200 }, () => ({ wins: [] }))]);
    assert.deepEqual(await matchWindow({ request: r.request, pid: 42, wait: r.wait, then: AFTER_LAUNCH }), { ok: false, why: "none" });
    assert.equal(r.calls.filter(([c]) => c === "bind").length, 0);
  });
  it("MDR3 a cancelled match binds nothing and stops reading", async () => {
    const { matchWindow, AFTER_LAUNCH } = await load();
    let stop = false;
    const r = rig([{ err: "not_ready" }, { wins: [win(0)] }, { wins: [win(0)] }]);
    const request = async (c, a) => { const got = await r.request(c, a); stop = true; return got; };
    assert.deepEqual(await matchWindow({ request, pid: 42, wait: r.wait, then: AFTER_LAUNCH, cancelled: () => stop }), { ok: false, why: "cancelled" });
    assert.equal(r.calls.length, 1);
  });
});
