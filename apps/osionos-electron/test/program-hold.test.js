"use strict";

const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const { XVFB, programRig, until } = require("./program-rig");

// PP5 injects only one failure so rollback can use the same connection.
function countCalls(main, failAt) {
  const calls = [];
  const x11 = { ...main };
  for (const [name, method] of Object.entries(main)) {
    if (typeof method !== "function") continue;
    x11[name] = (...args) => {
      calls.push(name);
      if (calls.length === failAt) return Promise.reject(new Error("injected failure"));
      return method(...args);
    };
  }
  return { x11, calls };
}

describe("holding a program", XVFB, () => {
  const rig = programRig(200);

  it("PP5 rolls back a failure at every X11 call in a hold", async (t) => {
    const { internAtoms } = await import("../native/programWindow.mjs");
    const { holdWindow, releaseWindow } = await import("../native/programHold.mjs");
    const atoms = await internAtoms(rig.main);
    const target = async () => ({ window: (await rig.program()).w, host: rig.host, ownPid: process.pid });
    const baseline = countCalls(rig.main);
    const first = await target();
    const held = await holdWindow(baseline.x11, atoms, first);
    await releaseWindow(rig.main, { ...first, ...held });

    for (const [index, name] of baseline.calls.entries()) {
      await t.test(`PP5 call ${index + 1} (${name})`, async () => {
        const request = await target();
        const { x11 } = countCalls(rig.main, index + 1);
        let result;
        try {
          await assert.rejects(async () => { result = await holdWindow(x11, atoms, request); }, /injected failure/);
          assert.equal((await rig.main.queryTree(request.window)).parent, rig.main.root);
          const attrs = await rig.main.getWindowAttributes(request.window);
          assert.equal(attrs.viewable, true);
          assert.deepEqual(await rig.containers(), []);
          assert.equal(attrs.yourEventMask, 0);
        } finally {
          // A missed rejection must not contaminate the remaining PP5 cases.
          if (result) await releaseWindow(rig.main, { ...request, ...result });
        }
      });
    }
  });

  // PP2: main's process can die between any two requests of a release (its host window gone, the
  // whole of ASAP exiting); the program must still end mapped at the root. Under a framing window
  // manager the save-set gives a program to the container's frame, not the root: KWin then
  // destroys a program that was unmapped there (kate gone 5 of 10, 2026-12-17), so the program is
  // never unmapped inside its container at any cut.
  it("PP2 a main that dies at any step of a release leaves the program mapped at the root", async (t) => {
    const { internAtoms } = await import("../native/programWindow.mjs");
    const { holdWindow, releaseWindow } = await import("../native/programHold.mjs");
    const atoms = await internAtoms(rig.main);
    for (let step = 0; step < 7; step += 1) {
      await t.test(`PP2 dies after ${step} release requests`, async () => {
        const { w } = await rig.program();
        const dying = await rig.connect();
        const held = await holdWindow(dying, atoms, { window: w, host: rig.host, ownPid: process.pid });
        let sent = 0;
        const cut = new Proxy(dying, { get: (target, name) => (typeof target[name] !== "function" ? target[name]
          : (...args) => (sent++ < step ? target[name](...args) : Promise.reject(new Error("dead")))) });
        await releaseWindow(cut, { window: w, ...held });
        await dying.sync();
        const inside = (await rig.main.queryTree(w)).parent === held.box;
        assert.ok(!inside || (await rig.main.getWindowAttributes(w)).mapped, `unmapped inside its container after ${step} requests`);
        dying.close();
        // The server maps the save-set before it frees the container, so both are waited for.
        await until(async () => (await rig.main.getWindowAttributes(w)).viewable && !(await rig.containers()).length,
          `the program mapped and no container after ${step} requests`);
        assert.equal((await rig.main.queryTree(w)).parent, rig.main.root);
      });
    }
  });

  // PP2 under KWin: KWin frames the container, so the core save-set handed kate to KWin's frame of
  // it, and KWin destroyed the frame with kate inside (pp2-killA 16 of 20, xev trace, 2026-12-17).
  it("PP2 a main that dies while a window manager frames its container leaves the program at the root", async () => {
    const { internAtoms } = await import("../native/programWindow.mjs");
    const { holdWindow } = await import("../native/programHold.mjs");
    const atoms = await internAtoms(rig.main);
    const { w } = await rig.program();
    const dying = await rig.connect();
    const wm = await rig.connect();
    try {
      const held = await holdWindow(dying, atoms, { window: w, host: rig.host, ownPid: process.pid });
      const frame = await wm.createWindow({ parent: wm.root, x: 0, y: 0, width: 800, height: 600 });
      await wm.reparentWindow(held.box, frame, 0, 0);
      dying.close();
      await until(async () => !(await rig.containers()).length, "the container gone");
      await wm.destroyWindow(frame);
      await until(async () => (await rig.main.getWindowAttributes(w)).viewable, "the program mapped");
      assert.equal((await rig.main.queryTree(w)).parent, rig.main.root);
    } finally {
      wm.close();
    }
  });

  async function placedProgram() {
    const panes = rig.createPanes();
    let made;
    rig.launching(async () => { made = await rig.program({ extents: [17, 17, 11, 34] }); });
    assert.deepEqual(await panes.open("t1", "app"), { ok: true });
    await panes.place("t1", { x: 10, y: 20, width: 400, height: 300 });
    const box = (await rig.main.queryTree(made.w)).parent;
    assert.equal((await rig.main.getWindowAttributes(box)).viewable, true);
    return { ...made, panes, box };
  }

  // PP6 uses the program's connection so the events are independent of main's requests.
  it("PP6 a program reparenting itself to the root releases the tab and destroys its container", async () => {
    const { x, w, panes, box } = await placedProgram();
    await x.reparentWindow(w, x.root, 0, 0);
    await until(() => rig.states.includes("t1:released"), "release after reparent");
    assert.deepEqual(panes.held(), []);
    assert.equal((await rig.main.queryTree(w)).parent, x.root);
    assert.ok(!(await rig.main.queryTree(x.root)).children.includes(box));
  });

  it("PP6 one program resize is corrected to the scaled pane size including frame extents", async () => {
    const { x, w } = await placedProgram();
    await x.configureWindow(w, { width: 200, height: 100 });
    await until(async () => {
      const g = await rig.main.getGeometry(w);
      return g.width === 634 && g.height === 495;
    }, "the scaled 600 by 450 pane plus frame extents");
    assert.deepEqual(rig.states, ["t1:held"]);
  });

  it("PP6 five rapid program resizes hide the pane and unmap the container", async () => {
    const { x, w, box } = await placedProgram();
    for (let i = 0; i < 5; i += 1) await x.configureWindow(w, { width: 200 + i, height: 100 });
    await until(() => rig.states.includes("t1:hidden"), "hidden after repeated resizes");
    assert.equal((await rig.main.getWindowAttributes(box)).mapped, false);
  });
});
