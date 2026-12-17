"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");

const load = () => import("../native/macDock.mjs");

const PID = 4242;
const FRAME = { x: 50, y: 60, w: 700, h: 500 };

function fakeClient(overrides = {}) {
  const sent = [];
  const answers = {
    allow: () => ({ ok: true }),
    windows: () => ({ wins: [{ i: 0, n: 77, std: true, why: "ok" }] }),
    bind: () => ({ frame: FRAME }),
    hide: () => ({ ok: true }),
    unhide: () => ({ ok: true }),
    hidden: () => ({ hidden: true }),
    order: () => ({ prog: 77, host: 5, hostAbove: false }),
    ...overrides,
  };
  let closed = 0;
  let revived = 0;
  return {
    sent,
    closed: () => closed,
    revived: () => revived,
    request(command, args) {
      sent.push([command, ...args].join(" "));
      const answer = answers[command];
      if (answer instanceof Error) return Promise.reject(answer);
      return Promise.resolve(answer ? answer(args) : { ok: true });
    },
    close() { closed += 1; },
    revive() { revived += 1; },
  };
}

function setup({ client = fakeClient(), refusal = null, bundle = "/Applications/Calc.app", launchRecord = { pid: PID, start: "s" }, clock } = {}) {
  const states = [];
  const lines = [];
  const launched = [];
  const forgotten = [];
  const host = { number: () => 5, bounds: () => ({ x: 100, y: 100, width: 1000, height: 800 }), moveAbove: () => {} };
  const records = {
    async launch(id, bundlePath, start) {
      const result = await start();
      return launchRecord ? { ...result, record: { id, ...launchRecord } } : { ...result, handoff: "already_running" };
    },
    live: async () => ({ pid: PID, start: "s" }),
    forget: (id) => forgotten.push(id),
  };
  const timers = { setTimeout: () => 0, clearTimeout: () => {} };
  const deps = {
    client, records, host, timers,
    now: clock || (() => 0),
    launch: async (id) => { launched.push(id); return { ok: true }; },
    bundlePath: () => bundle,
    refusal: async () => refusal,
    onState: (tabId, state) => states.push(`${tabId}:${state}`),
    log: (line) => lines.push(line),
    wait: async () => {},
  };
  return { deps, client, states, lines, launched, forgotten };
}

const settled = () => new Promise((resolve) => setImmediate(resolve));

test("open docks the one recorded pid, hidden until placed, and reports held", async () => {
  const { createMacDock } = await load();
  const t = setup();
  const dock = createMacDock(t.deps);
  assert.deepEqual(await dock.open("t1", "calc"), { ok: true });
  assert.deepEqual(t.client.sent, [`allow ${PID}`, `windows ${PID}`, `bind ${PID} 0`, `hide ${PID}`]);
  assert.deepEqual(t.states, ["t1:held"]);
  assert.deepEqual(await dock.open("t1", "calc"), { ok: false, reason: "busy" });
  assert.equal(dock.holding(), true);
});

test("MD14: a refusing host launches the program in its own window and names why", async () => {
  const { createMacDock } = await load();
  const t = setup({ refusal: "fullscreen" });
  const dock = createMacDock(t.deps);
  assert.deepEqual(await dock.open("t1", "calc"), { ok: false, reason: "fullscreen" });
  assert.deepEqual(t.launched, ["calc"]);
  assert.deepEqual(t.client.sent, []);
});

test("QC5: a handoff or a non-bundle app is never docked; a missed window drops the pid", async () => {
  const { createMacDock } = await load();
  const handoff = setup({ launchRecord: null });
  assert.deepEqual(await createMacDock(handoff.deps).open("t1", "calc"), { ok: false, reason: "opened_outside" });
  assert.deepEqual(handoff.client.sent, []);
  const noBundle = setup({ bundle: null });
  assert.deepEqual(await createMacDock(noBundle.deps).open("t1", "calc"), { ok: false, reason: "opened_outside" });
  assert.deepEqual(noBundle.launched, ["calc"]);
  const twoWindows = setup({ client: fakeClient({ windows: () => ({ wins: [{ i: 0, n: 1, std: true }, { i: 1, n: 2, std: true }] }) }) });
  assert.deepEqual(await createMacDock(twoWindows.deps).open("t1", "calc"), { ok: false, reason: "opened_outside" });
  assert.ok(twoWindows.client.sent.includes(`drop ${PID}`));
  assert.deepEqual(twoWindows.forgotten, ["calc"]);
});

test("place sets the frame and shows; place null hides; close restores the dock-time frame", async () => {
  const { createMacDock } = await load();
  const t = setup();
  const dock = createMacDock(t.deps);
  await dock.open("t1", "calc");
  t.client.sent.length = 0;
  await dock.place("t1", { x: 110, y: 140, width: 600, height: 400 });
  await settled();
  assert.deepEqual(t.client.sent.slice(0, 2), [`set ${PID} 110 140 600 400`, `unhide ${PID}`]);
  assert.ok(t.client.sent.includes("order 77 5"), "the settle watch orders the host under the program");
  t.client.sent.length = 0;
  await dock.place("t1", null);
  assert.deepEqual(t.client.sent, ["unfollow", `hide ${PID}`]);
  t.client.sent.length = 0;
  assert.deepEqual(await dock.close("t1"), { released: true });
  assert.deepEqual(t.client.sent, [`unhide ${PID}`, `set ${PID} 50 60 700 500`, `drop ${PID}`]);
  assert.deepEqual(t.states, ["t1:held", "t1:held", "t1:hidden", "t1:released"]);
  assert.equal(t.client.closed(), 1, "the last undock ends the helper");
  assert.equal(dock.holding(), false);
});

test("MD14: a host on another Space undocks the program with a line", async () => {
  const { createMacDock } = await load();
  const t = setup({ client: fakeClient({ order: () => ({ prog: 77, host: null }) }) });
  const dock = createMacDock(t.deps);
  await dock.open("t1", "calc");
  await dock.place("t1", { x: 110, y: 140, width: 600, height: 400 });
  await settled();
  await settled();
  assert.deepEqual(t.states.at(-1), "t1:released");
  assert.match(t.lines.join("\n"), /calc undocked: another_space/);
});

test("MD13: a hidden program that showed itself is hidden again when the host loses focus", async () => {
  const { createMacDock } = await load();
  const t = setup({ client: fakeClient({ hidden: () => ({ hidden: false }) }) });
  const dock = createMacDock(t.deps);
  await dock.open("t1", "calc");
  t.client.sent.length = 0;
  await dock.hostInactive();
  assert.deepEqual(t.client.sent, [`hidden ${PID}`, `hide ${PID}`]);
});

test("MD15/MD18: cover hides shown programs and the uncover shows them again", async () => {
  const { createMacDock } = await load();
  const t = setup();
  const dock = createMacDock(t.deps);
  await dock.open("t1", "calc");
  await dock.open("t2", "calc");
  await dock.place("t1", { x: 110, y: 140, width: 600, height: 400 });
  await settled();
  t.client.sent.length = 0;
  const uncover = await dock.cover();
  assert.deepEqual(t.client.sent, [`hide ${PID}`]);
  t.client.sent.length = 0;
  await uncover();
  assert.equal(t.client.sent[0], `unhide ${PID}`);
});

test("MD14: host minimised hides the shown program; back shows it", async () => {
  const { createMacDock } = await load();
  const t = setup();
  const dock = createMacDock(t.deps);
  await dock.open("t1", "calc");
  await dock.place("t1", { x: 110, y: 140, width: 600, height: 400 });
  await settled();
  t.client.sent.length = 0;
  await dock.hostAway();
  await dock.hostAway();
  assert.deepEqual(t.client.sent, [`hide ${PID}`]);
  t.client.sent.length = 0;
  await dock.hostBack();
  assert.equal(t.client.sent[0], `unhide ${PID}`);
});

test("MD4/MD19: a host move or resize asks the helper to follow at the docked offset and size", async () => {
  const { createMacDock } = await load();
  const t = setup();
  const dock = createMacDock(t.deps);
  await dock.open("t1", "calc");
  await dock.place("t1", { x: 110, y: 140, width: 600, height: 400 });
  await settled();
  t.client.sent.length = 0;
  dock.hostMoved();
  dock.hostMoved();
  assert.deepEqual(t.client.sent, [`follow 5 ${PID} 10 40 -400 -400`], "one follow per burst; the slot is 400 px narrower and shorter than the host");
});

test("MD15: a covered slot (place null) hides the shown program and ends its follow", async () => {
  const { createMacDock } = await load();
  const t = setup();
  const dock = createMacDock(t.deps);
  await dock.open("t1", "calc");
  await dock.place("t1", { x: 110, y: 140, width: 600, height: 400 });
  t.client.sent.length = 0;
  await dock.place("t1", null);
  assert.deepEqual(t.client.sent, ["unfollow", `hide ${PID}`]);
  assert.deepEqual(t.states.at(-1), "t1:hidden");
  dock.hostMoved();
  assert.deepEqual(t.client.sent.length, 2, "a hidden program is not followed");
});

test("MD25: a helper death releases every tab, recovers once, then turns docking off", async () => {
  const { createMacDock } = await load();
  let time = 0;
  const t = setup({ clock: () => time });
  const dock = createMacDock(t.deps);
  await dock.open("t1", "calc");
  t.client.sent.length = 0;
  await dock.helperDied("eof");
  assert.equal(t.client.revived(), 1);
  assert.deepEqual(t.client.sent, [`allow ${PID}`, `bind ${PID} 0`, `set ${PID} 50 60 700 500`, `unhide ${PID}`, `drop ${PID}`]);
  assert.deepEqual(t.states, ["t1:held", "t1:released"]);
  assert.equal(dock.holding(), false);
  time += 1000;
  await dock.helperDied("eof");
  assert.equal(dock.isOff(), true, "a second death within 5 s turns docking off");
  assert.deepEqual(await dock.open("t2", "calc"), { ok: false, reason: "helper_off" });
});

test("MD25: turning itself off tells the owner once, and only then", async () => {
  const { createMacDock } = await load();
  let time = 0;
  const told = [];
  const t = setup({ clock: () => time });
  t.deps.onOff = () => told.push("off");
  const dock = createMacDock(t.deps);
  await dock.open("t1", "calc");
  await dock.helperDied("eof");
  assert.deepEqual(told, [], "a revived helper is not news");
  time += 1000;
  await dock.helperDied("eof");
  await dock.helperDied("eof");
  assert.deepEqual(told, ["off"]);
});

test("MD20: misaligned after a move → hidden, re-docked on the next host activation", async () => {
  const { createMacDock } = await load();
  const t = setup({ client: fakeClient({ frame: () => ({ frame: { x: 0, y: 0, w: 600, h: 400 } }) }) });
  const jobs = [];
  t.deps.timers = { setTimeout: (fn, ms) => { if (ms === 500) jobs.push(fn); return jobs.length; }, clearTimeout: () => {} };
  const dock = createMacDock(t.deps);
  await dock.open("t1", "calc");
  await dock.place("t1", { x: 110, y: 140, width: 600, height: 400 });
  await settled();
  dock.hostMoved();
  t.client.sent.length = 0;
  jobs.pop()();
  await settled();
  assert.deepEqual(t.client.sent, [`frame ${PID}`, `hide ${PID}`]);
  t.client.sent.length = 0;
  dock.hostActive();
  await settled();
  assert.ok(t.client.sent.includes(`set ${PID} 110 140 600 400`), t.client.sent.join(","));
  assert.ok(t.client.sent.includes(`unhide ${PID}`));
});
