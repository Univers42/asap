"use strict";

// Programs shown inside their pane (ruling PH1–PH12), against a real Xvfb: a fake window manager
// keeps _NET_CLIENT_LIST, a fake program makes its window, and main's own connection holds it in
// a container over ASAP's window (there is no real WM here, so a configure lands as asked).

const { describe, it, before, after, beforeEach, afterEach } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { spawn, spawnSync } = require("node:child_process");
const { pathToFileURL } = require("node:url");

const load = (file) => import(pathToFileURL(path.join(__dirname, "..", "native", file)).href);
const hasXvfb = process.platform === "linux" && spawnSync("Xvfb", ["-help"], { stdio: "ignore" }).error === undefined;
const PROGRAM_PID = 4242;
const until = async (fn, what) => {
  for (let i = 0; i < 80; i += 1) {
    if (await fn()) return;
    await new Promise((r) => setTimeout(r, 25));
  }
  assert.fail(`timed out waiting for ${what}`);
};

describe("program panes", { skip: hasXvfb ? false : "needs Xvfb (Linux)" }, () => {
  let server;
  let display;
  let wire;
  let panesModule;
  let rig;

  before(async () => {
    for (let n = 160; n < 180 && !display; n += 1) {
      if (fs.existsSync(`/tmp/.X11-unix/X${n}`) || fs.existsSync(`/tmp/.X${n}-lock`)) continue;
      server = spawn("Xvfb", [`:${n}`, "-screen", "0", "1024x768x24", "-nolisten", "tcp", "-noreset"], { stdio: "ignore" });
      display = `:${n}`;
    }
    await until(() => fs.existsSync(`/tmp/.X11-unix/X${display.slice(1)}`), "Xvfb");
    wire = await load("x11Wire.mjs");
    panesModule = await load("programPanes.mjs");
  });
  after(() => server?.kill());

  beforeEach(async () => {
    const connect = () => wire.connectX11({ display });
    const [wm, asap, main] = await Promise.all([connect(), connect(), connect()]);
    const atom = (n) => wm.internAtom(n);
    const listed = [];
    const programs = [];
    const states = [];
    const host = await asap.createWindow({ parent: asap.root, x: 50, y: 40, width: 800, height: 600 });
    await asap.mapWindow(host);
    // A real WM drops a destroyed window from its list; the server then hands a closed client's id
    // range to the next one, so a stale list would hide the next test's window as "already there".
    const publish = async () => wm.changeProperty(wm.root, await atom("_NET_CLIENT_LIST"), 33, listed);
    await publish();
    // A program: its own connection, a normal window with a pid and a class, listed by the "WM".
    async function program({ cls = "kate", extents = null, deleteProtocol = true, list = true } = {}) {
      const x = await connect();
      const w = await x.createWindow({ parent: x.root, x: 100, y: 100, width: 300, height: 200 });
      await x.changeProperty(w, await atom("_NET_WM_PID"), 6, [PROGRAM_PID]);
      await x.changeProperty(w, 67, 31, Buffer.from(`${cls}\0${cls[0].toUpperCase()}${cls.slice(1)}\0`));
      if (extents) await x.changeProperty(w, await atom("_GTK_FRAME_EXTENTS"), 6, extents);
      if (deleteProtocol) await x.changeProperty(w, await atom("WM_PROTOCOLS"), 4, [await atom("WM_DELETE_WINDOW")]);
      await x.mapWindow(w);
      programs.push(x);
      if (list) { listed.push(w); await publish(); }
      return { x, w };
    }
    let next = null;
    const panes = panesModule.createProgramPanes({
      x11: main,
      host,
      ownPid: process.pid,
      launch: async () => { await next?.(); return { ok: true }; },
      windowClass: async (id) => (id === "unknown" ? null : "kate"),
      onState: (tabId, state) => states.push(`${tabId}:${state}`),
      scale: () => 1.5,
      findMs: 1500,
      closeGraceMs: 300,
    });
    rig = { wm, asap, main, host, program, panes, states, launching: (fn) => { next = fn; }, programs };
  });
  afterEach(() => {
    for (const x of [rig.wm, rig.asap, rig.main, ...rig.programs]) x.close();
  });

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

  it("takes the single new window when the entry has no class, never ASAP's own", async () => {
    rig.launching(async () => {
      const own = await rig.asap.createWindow({ parent: rig.asap.root, x: 0, y: 0, width: 10, height: 10 });
      await rig.asap.changeProperty(own, await rig.wm.internAtom("_NET_WM_PID"), 6, [process.pid]);
      await rig.program({ cls: "anything" });
    });
    await rig.wm.changeProperty(rig.wm.root, await rig.wm.internAtom("_NET_CLIENT_LIST"), 33, []);
    assert.deepEqual(await rig.panes.open("t1", "unknown"), { ok: true });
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

  it("a focused slot asks the window manager to activate the container, as a pager would", async () => {
    let made;
    rig.launching(async () => { made = await rig.program(); });
    await rig.panes.open("t1", "app");
    await rig.panes.place("t1", { x: 0, y: 0, width: 100, height: 100 });
    const box = (await rig.main.queryTree(made.w)).parent;
    const asked = [];
    rig.wm.onEvent((e) => { if (e.type === "client") asked.push(e); });
    await rig.wm.changeWindowAttributes(rig.wm.root, { eventMask: wire.EVENT_MASK.substructureNotify });
    assert.equal(await rig.panes.focus("t1"), true);
    assert.equal(await rig.panes.focus("t2"), false, "no held tab, nothing asked");
    await until(() => asked.length === 1, "the activation request");
    assert.equal(asked[0].window, box);
    assert.equal(asked[0].atom, await rig.wm.internAtom("_NET_ACTIVE_WINDOW"));
    assert.deepEqual(asked[0].data, [2, 0, rig.host], "source pager, no timestamp, ASAP active");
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
