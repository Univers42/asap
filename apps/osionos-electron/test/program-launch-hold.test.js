"use strict";

// Devil ruling S9 re-rule (LP2, LP3, LP5, LP12): a tab holds, follows and closes only the one
// process its launch recorded, and a find whose process ended stops early with a reason, against a
// real Xvfb. The rig's launch records pid 4242 on this host; `rig.life` says whether it still runs.

const os = require("node:os");
const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const { XVFB, programRig, until } = require("./program-rig");

const owner = (life, over = {}) => ({
  runs: async () => life.running, carrierAlive: async () => life.carrier, bootId: async () => "boot",
  host: os.hostname(), clientPid: async () => null, sameNamespace: async () => true, ...over,
});

describe("program tabs hold only the launched process", XVFB, () => {
  const rig = programRig(240);

  it("T-LP2b a same-class window from another process or host is not held: it opened outside", async () => {
    const decoys = [];
    rig.launching(async () => { decoys.push(await rig.program({ pid: [5151] }), await rig.program({ machine: "elsewhere" })); });
    const panes = rig.createPanes({ findMs: 400 });
    assert.deepEqual(await panes.open("t1", "app"), { ok: false, reason: "opened_outside" });
    for (const d of decoys) assert.equal((await rig.main.queryTree(d.w)).parent, rig.main.root);
    assert.deepEqual(panes.held(), []);
  });

  it("LP3 a window the X server says another client made is not held, whatever _NET_WM_PID says", async () => {
    let made;
    rig.launching(async () => { made = await rig.program(); });
    const panes = rig.createPanes({ findMs: 400, owner: owner(rig.life, { clientPid: async () => 4243 }) });
    assert.deepEqual(await panes.open("t1", "app"), { ok: false, reason: "opened_outside" });
    assert.equal((await rig.main.queryTree(made.w)).parent, rig.main.root);
  });

  it("LP2 a hand-off launch (flatpak, gtk-launch, no single process) is never searched", async () => {
    let made;
    const panes = rig.createPanes({ launch: async () => { made = await rig.program(); return { ok: true, handoff: "flatpak" }; } });
    assert.deepEqual(await panes.open("t1", "app"), { ok: false, reason: "handoff" });
    assert.equal((await rig.main.queryTree(made.w)).parent, rig.main.root);
    assert.deepEqual(panes.held(), []);
  });

  it("T-LP12a a launch whose process ends with no window is reported within 500 ms, not after findMs", async () => {
    rig.life.running = false;
    const panes = rig.createPanes({ findMs: 60000 });
    const t0 = Date.now();
    assert.deepEqual(await panes.open("t1", "app"), { ok: false, reason: "ended_without_window" });
    assert.ok(Date.now() - t0 <= 500, `reported after ${Date.now() - t0} ms`);
  });

  it("LP12 an ended launch that saw a class window from another owner says it opened outside", async () => {
    rig.life.running = false;
    rig.launching(async () => { await rig.program({ pid: [5151] }); });
    const panes = rig.createPanes({ findMs: 60000 });
    assert.deepEqual(await panes.open("t1", "app"), { ok: false, reason: "opened_outside" });
  });

  it("LP12 a window another program opens meanwhile, of another class, leaves no_new_window", async () => {
    let other;
    rig.launching(async () => { other = await rig.program({ pid: [5151], cls: "firefox" }); });
    const panes = rig.createPanes({ findMs: 400 });
    assert.deepEqual(await panes.open("t1", "app"), { ok: false, reason: "no_new_window" });
    assert.equal((await rig.main.queryTree(other.w)).parent, rig.main.root);
  });

  it("LP12 the launched process mapping only a window of another class says it opened outside", async () => {
    rig.launching(async () => { await rig.program({ cls: "gimp" }); });
    const panes = rig.createPanes({ findMs: 400 });
    assert.deepEqual(await panes.open("t1", "app"), { ok: false, reason: "opened_outside" });
  });

  it("T-LP12b a process still carrying the launch token keeps the find waiting out findMs", async () => {
    Object.assign(rig.life, { running: false, carrier: true });
    let scans = 0;
    rig.owner.carrierAlive = async () => { scans++; return true; };
    const panes = rig.createPanes({ findMs: 600 });
    const t0 = Date.now();
    assert.deepEqual(await panes.open("t1", "app"), { ok: false, reason: "no_new_window" });
    assert.ok(Date.now() - t0 >= 600, `ended after ${Date.now() - t0} ms`);
    assert.equal(scans, 1, "one carrier scan once the recorded process is gone, then only the wait");
  });

  it("LP5 a held window whose process no longer runs is released on close, never asked", async () => {
    let made;
    rig.launching(async () => { made = await rig.program(); });
    const panes = rig.createPanes({ findMs: 60000 });
    assert.deepEqual(await panes.open("t1", "app"), { ok: true });
    const asked = [];
    made.x.onEvent((e) => e.type === "client" && asked.push(e.data[0]));
    rig.life.running = false;
    assert.deepEqual(await panes.close("t1"), { released: true });
    await made.x.sync();
    assert.deepEqual(asked, []);
    assert.equal((await rig.main.queryTree(made.w)).parent, rig.main.root);
  });

  it("LP4 a tab whose process ended does not follow it to a later window of the class", async () => {
    let first;
    rig.launching(async () => { first = await rig.program(); });
    const panes = rig.createPanes({ findMs: 60000 });
    await panes.open("t1", "app");
    rig.life.running = false;
    await first.x.destroyWindow(first.w);
    await until(() => rig.states.includes("t1:closed"), "the tab closed with its process");
    const later = await rig.program();
    await new Promise((resolve) => setTimeout(resolve, 100));
    assert.equal((await rig.main.queryTree(later.w)).parent, rig.main.root);
    assert.deepEqual(panes.held(), []);
  });
});
