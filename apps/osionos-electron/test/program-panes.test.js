"use strict";

// Programs shown inside their pane (ruling PH1–PH12), against a real Xvfb: a fake window manager
// keeps _NET_CLIENT_LIST, a fake program makes its window, and main's own connection holds it in
// a container over ASAP's window (there is no real WM here, so a configure lands as asked).

const { describe, it, beforeEach } = require("node:test");
const assert = require("node:assert/strict");
const { XVFB, programRig, until } = require("./program-rig");

describe("program panes", XVFB, () => {
  const rig = programRig(160);
  beforeEach(() => { rig.panes = rig.createPanes(); });

  it("holds the new window in a container over ASAP's window, placed and scaled, offset by its frame", async () => {
    let made;
    rig.launching(async () => { made = await rig.program({ extents: [17, 17, 11, 34] }); });
    assert.deepEqual(await rig.panes.open("t1", "app"), { ok: true });
    const box = (await rig.main.queryTree(made.w)).parent;
    assert.equal((await rig.main.queryTree(box)).parent, rig.main.root, "never inside ASAP's own window (a crash would destroy it)");
    assert.deepEqual((await rig.main.getProperty(box, 68, 33)).values, [rig.host], "kept above ASAP by the window manager");
    assert.deepEqual(rig.states, ["t1:held"]);
    await rig.panes.place("t1", { x: 10, y: 20, width: 400, height: 300 });
    const outer = await rig.main.getGeometry(box);
    assert.deepEqual([outer.x, outer.y, outer.width, outer.height], [65, 70, 600, 450]);
    const inner = await rig.main.getGeometry(made.w);
    assert.deepEqual([inner.x, inner.y, inner.width, inner.height], [-17, -11, 634, 495]);
    assert.equal((await rig.main.getWindowAttributes(box)).viewable, true);
    await rig.asap.configureWindow(rig.host, { x: 200, y: 100 });
    await until(async () => (await rig.main.getGeometry(box)).x === 215, "the container following ASAP");
    assert.equal((await rig.main.getGeometry(box)).y, 130);
    await rig.panes.place("t1", null);
    assert.equal((await rig.main.getWindowAttributes(box)).mapped, false);
  });

  it("leaves the program outside when two windows appear, or none of the entry's class", async () => {
    rig.launching(async () => { await rig.program(); await rig.program(); });
    assert.deepEqual(await rig.panes.open("t1", "app"), { ok: false, reason: "opened_outside" });
    rig.launching(async () => { await rig.program({ cls: "gimp" }); });
    assert.deepEqual(await rig.panes.open("t2", "app"), { ok: false, reason: "opened_outside" });
    assert.deepEqual(rig.panes.held(), []);
  });

  it("a closed tab hides the program and asks it to close; gone, its tab state says closed", async () => {
    let made;
    rig.launching(async () => { made = await rig.program(); });
    await rig.panes.open("t1", "app");
    await rig.panes.place("t1", { x: 0, y: 0, width: 100, height: 100 });
    const box = (await rig.main.queryTree(made.w)).parent;
    const asked = [];
    made.x.onEvent((e) => e.type === "client" && asked.push(e.data[0]));
    assert.deepEqual(await rig.panes.close("t1"), { closing: true });
    assert.equal((await rig.main.getWindowAttributes(box)).mapped, false, "hidden at once");
    await until(() => asked.length === 1, "WM_DELETE_WINDOW");
    assert.equal(asked[0], await rig.wm.internAtom("WM_DELETE_WINDOW"));
    await made.x.destroyWindow(made.w);
    await until(() => rig.states.includes("t1:closed"), "closed");
    assert.deepEqual(rig.panes.held(), []);
  });

  it("a program still running after the grace (it asked to save) goes back to the desktop, alive", async () => {
    let made;
    rig.launching(async () => { made = await rig.program(); });
    await rig.panes.open("t1", "app");
    assert.deepEqual(await rig.panes.close("t1"), { closing: true });
    await until(() => rig.states.includes("t1:released"), "released after the grace");
    assert.equal((await rig.main.queryTree(made.w)).parent, rig.main.root);
    assert.equal((await rig.main.getWindowAttributes(made.w)).mapped, true);
  });

  it("releases a program that cannot be asked, back on the desktop where it was drawn", async () => {
    let made;
    rig.launching(async () => { made = await rig.program({ deleteProtocol: false }); });
    await rig.panes.open("t1", "app");
    await rig.panes.place("t1", { x: 40, y: 60, width: 200, height: 100 });
    assert.deepEqual(await rig.panes.close("t1"), { released: true });
    const tree = await rig.main.queryTree(made.w);
    assert.equal(tree.parent, rig.main.root);
    const g = await rig.main.getGeometry(made.w);
    assert.deepEqual([g.x, g.y], [110, 130]);
    assert.ok(rig.states.includes("t1:released"));
  });

  it("releases every held window on the way out, and a program's own exit closes its tab", async () => {
    const made = [];
    rig.launching(async () => { made.push(await rig.program()); });
    await rig.panes.open("t1", "app");
    await rig.panes.open("t2", "app");
    await made[1].x.destroyWindow(made[1].w);
    await until(() => rig.states.includes("t2:closed"), "t2 closed");
    await rig.panes.releaseAll();
    assert.equal((await rig.main.queryTree(made[0].w)).parent, rig.main.root);
    assert.deepEqual(rig.panes.held(), []);
  });

  it("the keyboard the window manager gives the container goes on to the program", async () => {
    let made;
    rig.launching(async () => { made = await rig.program(); });
    await rig.panes.open("t1", "app");
    await rig.panes.place("t1", { x: 100, y: 100, width: 200, height: 200 });
    const box = (await rig.main.queryTree(made.w)).parent;
    await rig.wm.setInputFocus(box);
    await until(async () => (await rig.main.getInputFocus()).focus === made.w, "focus on the program");
  });

  it("ASAP's window going away puts every program back on the desktop", async () => {
    const made = [];
    rig.launching(async () => { made.push(await rig.program()); });
    await rig.panes.open("t1", "app");
    await rig.panes.open("t2", "app");
    await rig.panes.place("t1", { x: 0, y: 0, width: 100, height: 100 });
    await rig.asap.destroyWindow(rig.host);
    await until(() => rig.states.filter((x) => x.endsWith(":released")).length === 2, "both released");
    for (const m of made) assert.equal((await rig.main.queryTree(m.w)).parent, rig.main.root);
  });

  // PP3: minimizing ASAP unmaps its window. Activating it there would undo the minimize.
  it("ASAP's window unmapped hides the pane without activating ASAP, and mapped again puts it back", async () => {
    let made;
    rig.launching(async () => { made = await rig.program(); });
    await rig.panes.open("t1", "app");
    await rig.panes.place("t1", { x: 10, y: 20, width: 200, height: 100 });
    const box = (await rig.main.queryTree(made.w)).parent;
    const active = await rig.wm.internAtom("_NET_ACTIVE_WINDOW");
    const requests = [];
    rig.wm.onEvent((e) => e.type === "client" && e.atom === active && requests.push(e.window));
    await rig.wm.changeWindowAttributes(rig.wm.root, { eventMask: rig.wire.EVENT_MASK.substructureNotify });
    await rig.wm.setInputFocus(box);
    await until(async () => (await rig.main.getInputFocus()).focus === made.w, "focus on the program");
    await rig.asap.unmapWindow(rig.host);
    await until(() => rig.states.includes("t1:hidden"), "hidden");
    assert.equal((await rig.main.getWindowAttributes(box)).mapped, false);
    await rig.panes.place("t1", { x: 30, y: 40, width: 200, height: 100 });
    assert.equal((await rig.main.getWindowAttributes(box)).mapped, false, "no pane over a minimized ASAP");
    await rig.asap.mapWindow(rig.host);
    await until(() => rig.states.at(-1) === "t1:held", "held again");
    const g = await rig.main.getGeometry(box);
    assert.deepEqual([g.x, g.y, (await rig.main.getWindowAttributes(box)).viewable], [95, 100, true]);
    assert.deepEqual(requests, []);
  });

  // PP7d: an ASAP box (a dialog) takes the keyboard; no pane may stay over it holding keys.
  it("a cover hides every pane and gives a focused one's keyboard to ASAP; the last uncover puts them back", async () => {
    const made = [];
    rig.launching(async () => { made.push(await rig.program()); });
    await rig.panes.open("t1", "app");
    await rig.panes.open("t2", "app");
    await rig.panes.place("t1", { x: 10, y: 20, width: 200, height: 100 });
    await rig.panes.place("t2", { x: 300, y: 20, width: 200, height: 100 });
    const boxes = await Promise.all(made.map(async (m) => (await rig.main.queryTree(m.w)).parent));
    await rig.wm.setInputFocus(boxes[0]);
    await until(async () => (await rig.main.getInputFocus()).focus === made[0].w, "focus on the program");
    await rig.panes.cover();
    await rig.panes.cover();
    for (const box of boxes) assert.equal((await rig.main.getWindowAttributes(box)).mapped, false, "covered");
    assert.equal((await rig.main.getInputFocus()).focus, rig.host, "keyboard back on ASAP");
    await rig.panes.place("t1", { x: 30, y: 40, width: 200, height: 100 });
    assert.equal((await rig.main.getWindowAttributes(boxes[0])).mapped, false, "no pane while a box is up");
    await rig.panes.uncover();
    assert.equal((await rig.main.getWindowAttributes(boxes[0])).mapped, false, "a second box still up");
    await rig.panes.uncover();
    const g = await rig.main.getGeometry(boxes[0]);
    assert.deepEqual([g.x, g.y, (await rig.main.getWindowAttributes(boxes[0])).viewable], [95, 100, true]);
    assert.equal((await rig.main.getWindowAttributes(boxes[1])).viewable, true);
    assert.ok(!rig.states.some((s) => s.endsWith(":hidden")), "a cover is not a tab state");
  });

  it("a close while the program starts leaves its window outside, not held", async () => {
    let made;
    rig.launching(async () => {
      assert.deepEqual(await rig.panes.close("t1"), { released: true });
      made = await rig.program();
    });
    assert.deepEqual(await rig.panes.open("t1", "app"), { ok: false, reason: "closed" });
    assert.equal((await rig.main.queryTree(made.w)).parent, rig.main.root);
  });
});
