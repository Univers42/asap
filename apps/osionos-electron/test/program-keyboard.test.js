"use strict";

const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const { XVFB, programRig, until } = require("./program-rig");

describe("program keyboard and placement", XVFB, () => {
  const rig = programRig(220);
  const bounds = { x: 100, y: 100, width: 200, height: 200 };
  const mask = async (window) => (await rig.main.getWindowAttributes(window)).yourEventMask;

  async function openProgram(options) {
    const panes = rig.createPanes(options);
    let made;
    rig.launching(async () => { made = await rig.program(); });
    assert.deepEqual(await panes.open("t1", "app"), { ok: true });
    const box = (await rig.main.queryTree(made.w)).parent;
    return { panes, box, w: made.w };
  }

  // PP7c needs both the server's actual focus and the WM's activation request.
  for (const action of ["hide", "close", "releaseAll"]) {
    it(`PP7c ${action} returns the program's keyboard to ASAP and requests host activation`, async () => {
      const { panes, box, w } = await openProgram();
      await panes.place("t1", bounds);
      const active = await rig.wm.internAtom("_NET_ACTIVE_WINDOW");
      const requests = [];
      rig.wm.onEvent((e) => {
        if (e.type === "client" && e.atom === active) requests.push(e.window);
      });
      await rig.wm.changeWindowAttributes(rig.wm.root, { eventMask: rig.wire.EVENT_MASK.substructureNotify });
      await rig.wm.setInputFocus(box);
      await until(async () => (await rig.main.getInputFocus()).focus === w, "focus on the program");

      if (action === "hide") await panes.place("t1", null);
      if (action === "close") assert.deepEqual(await panes.close("t1"), { closing: true });
      if (action === "releaseAll") await panes.releaseAll();
      assert.equal((await rig.main.getInputFocus()).focus, rig.host);
      await until(() => requests.length > 0, "host activation");
      assert.deepEqual(requests, [rig.host]);
    });
  }

  it("PP7c hiding an unfocused pane leaves the keyboard with the other program", async () => {
    const { panes } = await openProgram();
    await panes.place("t1", bounds);
    const other = await rig.program();
    await rig.wm.setInputFocus(other.w);
    await panes.place("t1", null);
    assert.equal((await rig.main.getInputFocus()).focus, other.w);
  });

  // PP8 exact masks exclude even a single extra bit of input monitoring.
  it("PP8 main watches only properties, structure and focus while a tab is held", async () => {
    const { panes, box, w } = await openProgram();
    await panes.place("t1", bounds);
    const { property, structure, focus } = rig.wire.EVENT_MASK;
    assert.equal(await mask(rig.main.root), property);
    assert.equal(await mask(rig.host), structure);
    assert.equal(await mask(box), focus);
    assert.equal(await mask(w), structure);
    await panes.releaseAll();
    assert.equal(await mask(rig.main.root), 0);
    assert.equal(await mask(rig.host), 0);
  });

  it("PP13 a persistent width mismatch hides the container until placement succeeds", async () => {
    let mismatch = true;
    const x11 = { ...rig.main, async getGeometry(window) {
      const g = await rig.main.getGeometry(window);
      return mismatch && window === box ? { ...g, width: g.width + 1 } : g;
    } };
    // Caveat: PP13 counts requested waits because the server and event loop can take longer than 50 ms.
    let waited = 0;
    const timers = { clearTimeout, setTimeout(fn, ms) {
      waited += ms;
      return setTimeout(fn, ms);
    } };
    const { panes, box } = await openProgram({ x11, timers, placeCheckMs: 50 });
    waited = 0;
    await panes.place("t1", bounds);
    assert.equal(waited, 50);
    assert.equal((await rig.main.getWindowAttributes(box)).mapped, false);
    assert.deepEqual(rig.states, ["t1:held", "t1:hidden"]);
    mismatch = false;
    await panes.place("t1", bounds);
    assert.deepEqual(rig.states, ["t1:held", "t1:hidden", "t1:held"]);
    assert.equal((await rig.main.getWindowAttributes(box)).viewable, true);
  });

  it("PP14 fifty open and close cycles leave no containers, masks or extra listeners", async () => {
    // PP14 counts live subscriptions because the panes instance keeps its own listener.
    const live = new Set();
    const x11 = { ...rig.main, onEvent(fn) {
      const off = rig.main.onEvent(fn);
      live.add(off);
      return () => { live.delete(off); return off(); };
    } };
    const panes = rig.createPanes({ x11 });
    const baseline = live.size;
    rig.launching(() => rig.program({ deleteProtocol: false }));
    for (let i = 0; i < 50; i += 1) {
      assert.deepEqual(await panes.open(`t${i}`, "app"), { ok: true });
      assert.deepEqual(await panes.close(`t${i}`), { released: true });
    }
    assert.deepEqual(await rig.containers(), []);
    assert.equal(await mask(rig.main.root), 0);
    assert.equal(await mask(rig.host), 0);
    assert.equal(live.size, baseline);
  });
});
