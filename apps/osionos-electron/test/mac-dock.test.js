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
  const calls = [];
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
    onState: (...call) => {
      calls.push(call);
      const [tabId, state, extra] = call;
      states.push(extra === undefined ? `${tabId}:${state}` : `${tabId}:${state}:${JSON.stringify(extra)}`);
    },
    log: (line) => lines.push(line),
    wait: async () => {},
  };
  return { deps, client, states, calls, lines, launched, forgotten };
}

const settled = () => new Promise((resolve) => setImmediate(resolve));

test("open docks the one recorded pid, hidden until placed, and reports held", async () => {
  const { createMacDock } = await load();
  const t = setup();
  const dock = createMacDock(t.deps);
  assert.deepEqual(await dock.open("t1", "calc"), { ok: true });
  assert.deepEqual(t.client.sent, [`allow ${PID}`, `windows ${PID}`, `windows ${PID}`, `bind ${PID} 0`, `hide ${PID}`]);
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
  assert.deepEqual(t.client.sent.slice(0, 4), [`frame ${PID}`, `set ${PID} 110 140 600 400`, `frame ${PID}`, `unhide ${PID}`], "the read-back frame (MD11) has no size here, so nothing is centred");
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
  assert.deepEqual(t.client.sent, [`follow 5 ${PID} 10 40 -400 -400 0`], "one follow per burst; the slot is 400 px narrower and shorter than the host");
});

test("LB16: the follow carries the extrapolation toggle, on only for a literal true", async () => {
  const { createMacDock } = await load();
  const { encode } = await import("../native/macDockProtocol.mjs");
  for (const [extrapolate, flag] of [[true, 1], [false, 0], [undefined, 0], ["1", 0], [1, 0], ["true", 0], [null, 0], [{}, 0]]) {
    const t = setup();
    const dock = createMacDock({ ...t.deps, extrapolate });
    await dock.open("t1", "calc");
    await dock.place("t1", { x: 110, y: 140, width: 600, height: 400 });
    await settled();
    t.client.sent.length = 0;
    dock.hostMoved();
    assert.deepEqual(t.client.sent, [`follow 5 ${PID} 10 40 -400 -400 ${flag}`], String(extrapolate));
    assert.doesNotThrow(() => encode(1, "follow", t.client.sent[0].split(" ").slice(1).map(Number)), "a line the protocol accepts");
  }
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

test("MDR3: a program hidden when the helper died is shown again, even if the revived helper dies too", async () => {
  const { createMacDock } = await load();
  let time = 0;
  let unhides = 0;
  const client = fakeClient({ unhide: () => { unhides += 1; if (unhides === 1) throw new Error("helper gone"); return { ok: true }; } });
  // The fake answers a thrown answer as a rejected request, like a helper that died mid-request.
  const request = client.request.bind(client);
  client.request = (command, args) => { try { return request(command, args); } catch (e) { return Promise.reject(e); } };
  const t = setup({ client, clock: () => time });
  const dock = createMacDock(t.deps);
  await dock.open("t1", "calc");
  assert.ok(t.client.sent.includes(`hide ${PID}`), "docked programs wait hidden for the page");
  await dock.helperDied("no_answer");
  assert.equal(unhides, 1, "the revived helper was asked and died before answering");
  t.client.sent.length = 0;
  time += 1000;
  await dock.helperDied("no_answer");
  assert.equal(dock.isOff(), true);
  assert.equal(t.client.revived(), 2, "one last helper, only to show it");
  assert.deepEqual(t.client.sent, [`allow ${PID}`, `unhide ${PID}`, `drop ${PID}`], "no bind and no frame: no AX call");
  assert.ok(t.client.closed() >= 1);
  assert.ok(t.forgotten.includes("calc"));
  t.client.sent.length = 0;
  time += 1000;
  await dock.helperDied("eof");
  assert.deepEqual(t.client.sent, [], "nothing is left to show");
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

// MD11: a program that refuses the slot size keeps its own size and keeps the last position set.
function fixedSizeProgram(w, h) {
  const at = { x: FRAME.x, y: FRAME.y };
  return {
    set: ([, x, y]) => { at.x = x; at.y = y; return { ok: true }; },
    frame: () => ({ frame: { x: at.x, y: at.y, w, h } }),
  };
}

const SLOT = { x: 110, y: 140, width: 600, height: 400 };
const placings = (sent) => sent.filter((line) => line.startsWith("set ") || line.startsWith("frame "));

test("MD11: a fixed-size program is centred in its slot and the page is told, in the same state event", async () => {
  const { createMacDock } = await load();
  const t = setup({ client: fakeClient(fixedSizeProgram(400, 300)) });
  const dock = createMacDock(t.deps);
  await dock.open("t1", "calc");
  t.client.sent.length = 0;
  await dock.place("t1", SLOT);
  await settled();
  assert.deepEqual(t.client.sent.slice(0, 5), [`frame ${PID}`, `set ${PID} 110 140 600 400`, `frame ${PID}`, `set ${PID} 210 190 400 300`, `unhide ${PID}`]);
  assert.deepEqual(t.states, ["t1:held", 't1:held:{"fixedSize":true}']);
  t.client.sent.length = 0;
  dock.hostMoved();
  assert.deepEqual(t.client.sent, [`follow 5 ${PID} 110 90 -400 -400 0`], "the follow keeps the centred offset; the size it asks for stays the slot's");
});

test("MD11: a program larger than the slot keeps the top-left on that axis, never a negative offset", async () => {
  const { createMacDock } = await load();
  for (const [w, h, second] of [[800, 600, null], [800, 300, `set ${PID} 110 190 800 300`], [400, 500, `set ${PID} 210 140 400 500`]]) {
    const t = setup({ client: fakeClient(fixedSizeProgram(w, h)) });
    const dock = createMacDock(t.deps);
    await dock.open("t1", "calc");
    t.client.sent.length = 0;
    await dock.place("t1", SLOT);
    const want = [`frame ${PID}`, `set ${PID} 110 140 600 400`, `frame ${PID}`];
    assert.deepEqual(placings(t.client.sent), second ? [...want, second] : want, `${w}x${h}`);
    assert.deepEqual(t.states.at(-1), 't1:held:{"fixedSize":true}', `${w}x${h}`);
  }
});

test("MD11: within 1 pt of the slot is not a fixed size; the old two-argument state call is kept", async () => {
  const { createMacDock } = await load();
  for (const [w, h] of [[599, 401], [601, 399], [600, 400]]) {
    const t = setup({ client: fakeClient(fixedSizeProgram(w, h)) });
    const dock = createMacDock(t.deps);
    await dock.open("t1", "calc");
    t.client.sent.length = 0;
    await dock.place("t1", SLOT);
    assert.deepEqual(placings(t.client.sent), [`frame ${PID}`, `set ${PID} 110 140 600 400`, `frame ${PID}`], `${w}x${h}`);
    assert.deepEqual(t.calls.map((call) => call.length), [2, 2], `${w}x${h}`);
  }
});

test("MD11: a read-back that fails or has no frame keeps the slot as placed and the plain state", async () => {
  const { createMacDock } = await load();
  const failures = [() => Promise.reject(new Error("helper busy")), () => ({ frame: null, code: -25204 }), () => ({ frame: { x: 110, y: 140, w: 0, h: 0 } })];
  for (const [index, readBack] of failures.entries()) {
    let frames = 0;
    const t = setup({ client: fakeClient({ frame: () => (++frames === 1 ? { frame: FRAME } : readBack()) }) });
    const dock = createMacDock(t.deps);
    await dock.open("t1", "calc");
    t.client.sent.length = 0;
    frames = 0;
    await dock.place("t1", SLOT);
    await settled();
    assert.deepEqual(placings(t.client.sent), [`frame ${PID}`, `set ${PID} 110 140 600 400`, `frame ${PID}`], `case ${index}`);
    assert.deepEqual(t.calls.map((call) => call.length), [2, 2], `case ${index}`);
    t.client.sent.length = 0;
    dock.hostMoved();
    assert.deepEqual(t.client.sent, [`follow 5 ${PID} 10 40 -400 -400 0`], `case ${index}: no inset`);
  }
});

test("MD11: an odd margin rounds down to a whole point", async () => {
  const { createMacDock } = await load();
  const t = setup({ client: fakeClient(fixedSizeProgram(397, 297)) });
  const dock = createMacDock(t.deps);
  await dock.open("t1", "calc");
  await dock.place("t1", SLOT);
  assert.ok(t.client.sent.includes(`set ${PID} 211 191 397 297`), t.client.sent.join(", "));
});

test("MD11: every show centres from the page's rect, never from the last centred frame", async () => {
  const { createMacDock } = await load();
  const t = setup({ client: fakeClient(fixedSizeProgram(400, 300)) });
  const dock = createMacDock(t.deps);
  await dock.open("t1", "calc");
  await dock.place("t1", SLOT);
  t.client.sent.length = 0;
  await dock.place("t1", { x: 120, y: 150, width: 700, height: 500 });
  assert.deepEqual(placings(t.client.sent), [`frame ${PID}`, `set ${PID} 120 150 700 500`, `frame ${PID}`, `set ${PID} 270 250 400 300`]);
  await dock.place("t1", null);
  t.client.sent.length = 0;
  await dock.place("t1", SLOT);
  assert.deepEqual(placings(t.client.sent), [`frame ${PID}`, `set ${PID} 110 140 600 400`, `frame ${PID}`, `set ${PID} 210 190 400 300`]);
  await settled();
  t.client.sent.length = 0;
  dock.hostMoved();
  assert.deepEqual(t.client.sent, [`follow 5 ${PID} 110 90 -400 -400 0`]);
});

test("MD11/MD20: a centred program reads as aligned after a move", async () => {
  const { createMacDock } = await load();
  const t = setup({ client: fakeClient(fixedSizeProgram(400, 300)) });
  const jobs = [];
  t.deps.timers = { setTimeout: (fn, ms) => { if (ms === 500) jobs.push(fn); return jobs.length; }, clearTimeout: () => {} };
  const dock = createMacDock(t.deps);
  await dock.open("t1", "calc");
  await dock.place("t1", SLOT);
  await settled();
  dock.hostMoved();
  t.client.sent.length = 0;
  jobs.pop()();
  await settled();
  assert.deepEqual(t.client.sent, [`frame ${PID}`], "aligned: no hide");
});

test("MD11/MD20: the re-dock after a miss places the slot again, not the centred frame", async () => {
  const { createMacDock } = await load();
  const t = setup({ client: fakeClient(fixedSizeProgram(400, 300)) });
  const jobs = [];
  t.deps.timers = { setTimeout: (fn, ms) => { if (ms === 500) jobs.push(fn); return jobs.length; }, clearTimeout: () => {} };
  const dock = createMacDock(t.deps);
  await dock.open("t1", "calc");
  await dock.place("t1", SLOT);
  await settled();
  t.deps.host.bounds = () => ({ x: 150, y: 100, width: 1000, height: 800 });
  dock.hostMoved();
  jobs.pop()();
  await settled();
  assert.ok(t.client.sent.includes(`hide ${PID}`), "the program did not follow, so it is a miss");
  t.client.sent.length = 0;
  dock.hostActive();
  await settled();
  assert.deepEqual(placings(t.client.sent), [`frame ${PID}`, `set ${PID} 160 140 600 400`, `frame ${PID}`, `set ${PID} 260 190 400 300`]);
});

test("MDR3: a tab closed while its program is still being matched is never hidden, and its pid is dropped", async () => {
  const { createMacDock } = await load();
  const t = setup({ client: fakeClient({ windows: () => ({ err: "not_ready", code: -25204 }) }) });
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  t.deps.wait = () => gate;
  const dock = createMacDock(t.deps);
  const opening = dock.open("t1", "calc");
  await settled();
  assert.deepEqual(await dock.open("t1", "calc"), { ok: false, reason: "busy" }, "a pending match is state");
  assert.deepEqual(await dock.close("t1"), { released: true });
  release();
  assert.deepEqual(await opening, { ok: false, reason: "closed" });
  assert.ok(!t.client.sent.some((line) => line.startsWith("hide")), t.client.sent.join(", "));
  assert.ok(t.client.sent.includes(`drop ${PID}`));
  assert.deepEqual(t.forgotten, ["calc"]);
  assert.deepEqual(t.states, []);
  assert.equal(dock.holding(), false);
});

test("MDR3: releaseAll and a helper death cancel a pending match too", async () => {
  const { createMacDock } = await load();
  for (const end of [(dock) => dock.releaseAll(), (dock) => dock.helperDied("test")]) {
    const t = setup({ client: fakeClient({ windows: () => ({ wins: [] }) }) });
    let release;
    const gate = new Promise((resolve) => { release = resolve; });
    t.deps.wait = () => gate;
    const dock = createMacDock(t.deps);
    const opening = dock.open("t1", "calc");
    await settled();
    await end(dock);
    release();
    assert.deepEqual(await opening, { ok: false, reason: "closed" });
    assert.ok(!t.client.sent.some((line) => line.startsWith("hide")));
  }
});

test("MDR1: the launch deadline counts from the open call, so a slow record leaves fewer reads", async () => {
  const { createMacDock } = await load();
  let clock = 0;
  const t = setup({ client: fakeClient({ windows: () => ({ wins: [] }) }), clock: () => clock });
  const launch = t.deps.records.launch;
  t.deps.records.launch = async (...args) => { clock = 9_900; return launch(...args); };
  assert.deepEqual(await createMacDock(t.deps).open("t1", "calc"), { ok: false, reason: "opened_outside" });
  assert.equal(t.client.sent.filter((line) => line.startsWith("windows")).length, 3, "only the 30/60/120 ms reads fit");
});

test("MDR5: a refusal logs the raw AX code; -25211 while trusted is named, otherwise the line asks for Accessibility", async () => {
  const { createMacDock } = await load();
  const refused = { windows: () => ({ err: "not_trusted", code: -25211 }) };
  const trusted = setup({ client: fakeClient({ ...refused, trust: () => ({ trusted: true }) }) });
  assert.deepEqual(await createMacDock(trusted.deps).open("t1", "calc"), { ok: false, reason: "opened_outside" });
  assert.ok(trusted.lines.some((line) => line.includes("no_ax (-25211 while trusted)")), trusted.lines.join("\n"));
  const untrusted = setup({ client: fakeClient({ ...refused, trust: () => ({ trusted: false }) }) });
  assert.deepEqual(await createMacDock(untrusted.deps).open("t1", "calc"), { ok: false, reason: "not_trusted" });
  assert.ok(untrusted.lines.some((line) => line.includes("not_trusted (-25211)")), untrusted.lines.join("\n"));
  const other = setup({ client: fakeClient({ windows: () => ({ err: "no_ax", code: -25200 }) }) });
  assert.deepEqual(await createMacDock(other.deps).open("t1", "calc"), { ok: false, reason: "opened_outside" });
  assert.ok(other.lines.some((line) => line.includes("no_ax (-25200)")));
});

test("MDR4: a docked window that was destroyed is undocked with a line when it would be shown, never re-matched", async () => {
  const { createMacDock } = await load();
  const t = setup({ client: fakeClient({ frame: () => ({ frame: null, code: -25202 }) }) });
  const dock = createMacDock(t.deps);
  await dock.open("t1", "calc");
  t.client.sent.length = 0;
  await dock.place("t1", { x: 110, y: 140, width: 600, height: 400 });
  assert.ok(!t.client.sent.some((line) => line.startsWith("set ") && line.includes("110 140")), "never placed");
  assert.ok(!t.client.sent.some((line) => line.startsWith("windows")), "no silent re-match");
  assert.ok(t.lines.some((line) => line.includes("undocked: window_gone")));
  assert.deepEqual(t.states, ["t1:held", "t1:released"]);
  const busy = setup({ client: fakeClient({ frame: () => ({ frame: null, code: -25204 }) }) });
  const busyDock = createMacDock(busy.deps);
  await busyDock.open("t1", "calc");
  await busyDock.place("t1", { x: 110, y: 140, width: 600, height: 400 });
  assert.equal(busyDock.holding(), true, "a busy program (-25204) is not taken for gone");
});
