"use strict";

const { describe, it, beforeEach } = require("node:test");
const assert = require("node:assert/strict");
const { XVFB, programRig } = require("./program-rig");

describe("program capture", XVFB, () => {
  const rig = programRig(180);
  let panes;
  beforeEach(() => { panes = rig.createPanes(); });

  const parent = async (w) => (await rig.main.queryTree(w)).parent;

  // PP4 needs evidence of a launch even when the entry cannot identify a window.
  async function expectOutside(id, options, reason) {
    let made;
    rig.launching(async () => { made = await rig.program(options); });
    assert.deepEqual(await panes.open("t1", id), { ok: false, reason });
    assert.ok(made, "the program launched");
    assert.equal(await parent(made.w), rig.main.root);
    assert.deepEqual(await rig.containers(), []);
    assert.deepEqual(panes.held(), []);
  }

  it("PP4 launches an entry with no class on the desktop", async () => {
    await expectOutside("unknown", {}, "no_class");
  });

  it("PP4 refuses an empty _NET_WM_PID", async () => {
    await expectOutside("app", { pid: [] }, "opened_outside");
  });

  // A tray-only program (KNotes) shows no window at all: the page says it started with none,
  // not that it opened in its own window.
  it("a launch that adds no window is told apart from one whose window is refused", async () => {
    rig.launching(async () => {});
    assert.deepEqual(await panes.open("t1", "app"), { ok: false, reason: "no_new_window" });
    assert.deepEqual(panes.held(), []);
  });

  it("PP4 refuses a window with WM_TRANSIENT_FOR", async () => {
    await expectOutside("app", { transient: rig.host }, "opened_outside");
  });

  // PP4 puts both candidates in the same list before the find can choose either.
  async function expectOnlyProgram(options) {
    let other;
    let made;
    rig.launching(async () => {
      other = await rig.program(options);
      made = await rig.program();
    });
    assert.deepEqual(await panes.open("t1", "app"), { ok: true });
    assert.equal(await parent(other.w), rig.main.root);
    assert.deepEqual(await rig.containers(), [await parent(made.w)]);
  }

  it("PP4 ignores ASAP's own window even when its class matches", async () => {
    await expectOnlyProgram({ pid: [process.pid], cls: "kate" });
  });

  it("PP4 ignores a foreign window of another class", async () => {
    await expectOnlyProgram({ cls: "gimp" });
  });

  it("PP4 simultaneous opens hold two different program windows", async () => {
    const made = [];
    rig.launching(async () => { made.push(await rig.program()); });
    const results = await Promise.all([panes.open("t1", "app"), panes.open("t2", "app")]);
    assert.deepEqual(results, [{ ok: true }, { ok: true }]);
    assert.deepEqual(panes.held().sort(), ["t1", "t2"]);
    const boxes = await rig.containers();
    assert.equal(boxes.length, 2);
    const children = await Promise.all(boxes.map(async (box) => (await rig.main.queryTree(box)).children));
    assert.equal(made.length, 2);
    assert.notEqual(made[0].w, made[1].w);
    assert.deepEqual(children.flat().sort(), made.map(({ w }) => w).sort());
    assert.ok(children.every((windows) => windows.length === 1));
  });

  it("PP4 a second tab cannot take a re-listed held window", async () => {
    let made;
    rig.launching(async () => { made = await rig.program(); });
    assert.deepEqual(await panes.open("t1", "app"), { ok: true });
    const box = await parent(made.w);
    // PP4 omits the held window from the snapshot so only the ownership check can exclude it.
    await rig.publish([]);
    rig.launching(() => rig.publish([made.w]));
    assert.deepEqual(await panes.open("t2", "app"), { ok: false, reason: "opened_outside" });
    assert.deepEqual(panes.held(), ["t1"]);
    assert.equal(await parent(made.w), box);
    assert.deepEqual(await rig.containers(), [box]);
  });

  it("PP4 PP7c2 identifies the container as ASAP's without requesting focus on map", async () => {
    rig.launching(() => rig.program());
    assert.deepEqual(await panes.open("t1", "app"), { ok: true });
    const [box] = await rig.containers();
    const cardinals = async (name) => (await rig.main.getProperty(box, await rig.wm.internAtom(name), 6)).values;
    assert.deepEqual(await cardinals("_NET_WM_PID"), [process.pid]);
    assert.deepEqual((await rig.main.getProperty(box, 67, 31)).values, Buffer.from("asap-program\0ASAP\0"));
    // PP7c2 lets the WM distinguish mapping from a request for the keyboard.
    assert.deepEqual(await cardinals("_NET_WM_USER_TIME"), [0]);
  });

  it("PP7e keeps the container out of the window switcher as a dialog, which KWin never hides for an inactive host", async () => {
    rig.launching(() => rig.program());
    assert.deepEqual(await panes.open("t1", "app"), { ok: true });
    const [box] = await rig.containers();
    const atoms = async (name) => (await rig.main.getProperty(box, await rig.wm.internAtom(name), 4)).values;
    assert.deepEqual(await atoms("_NET_WM_WINDOW_TYPE"), [await rig.wm.internAtom("_NET_WM_WINDOW_TYPE_DIALOG")]);
    assert.ok((await atoms("_NET_WM_STATE")).includes(await rig.wm.internAtom("_KDE_NET_WM_STATE_SKIP_SWITCHER")));
  });
});

describe("program process", () => {
  it("counts a process as running until it has exited, and one it may not signal as running", async () => {
    const { processRunning } = await import("../native/programWindow.mjs");
    const { spawn } = require("node:child_process");
    assert.equal(processRunning(process.pid), true);
    const child = spawn(process.execPath, ["-e", ""], { stdio: "ignore" });
    await new Promise((resolve) => child.on("exit", resolve));
    assert.equal(processRunning(child.pid), false, "exited and reaped");
    if (process.getuid() !== 0) assert.equal(processRunning(1), true, "init, which this user may not signal");
  });
});
