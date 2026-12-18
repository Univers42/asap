"use strict";
// S10 on the main side: macOS docking stays dark until admitted and turned on in main's own box,
// the Accessibility prompt comes only from that box's Turn on (MD1, MD21), and the page's rect
// becomes a top-left screen frame. The helper and the dock are recorders here; no Mac needed.

const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const fs = require("node:fs");
const path = require("node:path");
const { createMacViews, macModules, helperPathOf } = require("../desktop-mac-dock");
const { startProgramViews } = require("../desktop-program-views");
const { tempDir } = require("./support/program-views-rig");

function fakeWindow() {
  const win = new EventEmitter();
  win.webContents = Object.assign(new EventEmitter(), { sent: [], send: (...a) => win.webContents.sent.push(a), getZoomFactor: () => 1 });
  win.getContentBounds = () => ({ x: 100, y: 50, width: 1000, height: 700 });
  win.getBounds = () => ({ x: 100, y: 22, width: 1000, height: 728 });
  win.getMediaSourceId = () => "window:4242:0";
  win.moveAbove = () => {};
  win.isFullScreen = () => false;
  win.isDestroyed = () => false;
  return win;
}

function macRig(t, { admitted = true, on = false, trusted = true, answer = true, env = {}, tellDockOff } = {}) {
  const dir = tempDir(t);
  const configFile = path.join(dir, "desktop-config.json");
  const optInFile = path.join(dir, "files-edition", "program-panes.json");
  fs.writeFileSync(configFile, JSON.stringify({ macDockAdmitted: admitted }));
  if (on) { fs.mkdirSync(path.dirname(optInFile)); fs.writeFileSync(optInFile, JSON.stringify({ on: true })); }
  const calls = [];
  const loads = [];
  const boxes = [];
  const held = new Set();
  const win = fakeWindow();
  const app = new EventEmitter();
  const client = {
    request: async (command, args) => { calls.push([command, ...args]); return command === "trust" ? { trusted: state.trusted } : {}; },
    close: () => calls.push(["client-close"]),
  };
  const dock = {
    isOff: () => false,
    holding: () => held.size > 0,
    open: async (tabId, appId) => { calls.push(["open", tabId, appId]); held.add(tabId); return { ok: true }; },
    place: async (tabId, rect) => calls.push(["place", tabId, rect]),
    close: async (tabId) => { held.delete(tabId); return { released: true }; },
    releaseAll: async () => { calls.push(["releaseAll"]); held.clear(); },
    cover: async () => { calls.push(["cover"]); return async () => calls.push(["uncover"]); },
  };
  for (const name of ["hostActive", "hostInactive", "hostMoved", "hostAway", "hostBack"]) dock[name] = () => calls.push([name]);
  const state = { trusted };
  const loaded = {
    helperPath: "/h.js",
    createMacDockClient: () => client,
    createLaunchRecords: () => ({}),
    createMacDock: (deps) => { state.deps = deps; return dock; },
    dockRefusal: () => null,
    readStageManager: async () => false,
  };
  const views = createMacViews({
    window: () => win, app, tellDockOff, systemApps: {}, screen: { getAllDisplays: () => [] }, env, configFile, optInFile, log: () => {},
    modules: async () => { loads.push("mac"); return loaded; },
    confirmOptIn: async (box) => { boxes.push(box); return answer; },
  });
  return { views, calls, loads, boxes, win, app, state, optInFile, held };
}

const trustCalls = (calls) => calls.filter(([c]) => c === "trust").map(([, mode]) => mode);

describe("macOS docking main side (S10)", () => {
  it("MD1 off by default: no module, no helper, the page sees off", async (t) => {
    const { views, calls, loads } = macRig(t);
    assert.deepEqual(await views.available(), { available: false, reason: "off" });
    assert.deepEqual(await views.open("t1", "app"), { ok: false, reason: "not_available" });
    assert.deepEqual([calls, loads], [[], []]);
  });

  it("MD1 Turn on asks once, saves the choice, and prompts for Accessibility once", async (t) => {
    const { views, calls, boxes, optInFile } = macRig(t, { trusted: false });
    assert.deepEqual(await views.chooseOptIn(), { ok: true, on: true });
    assert.deepEqual(boxes, [{ on: false, trusted: false }]);
    assert.deepEqual(JSON.parse(fs.readFileSync(optInFile, "utf8")), { on: true });
    assert.deepEqual(trustCalls(calls), ["check", "prompt"]);
    assert.equal(calls.at(-1)[0], "client-close");
  });

  it("MD21 on but untrusted: the page hears not_trusted, nothing prompts, the helper ends", async (t) => {
    const { views, calls, boxes } = macRig(t, { on: true, trusted: false });
    assert.deepEqual(await views.available(), { available: false, reason: "not_trusted" });
    assert.deepEqual(await views.open("t1", "app"), { ok: false, reason: "not_trusted" });
    assert.ok(!trustCalls(calls).includes("prompt"));
    assert.ok(calls.some(([c]) => c === "client-close"));
    await views.chooseOptIn();
    assert.deepEqual(boxes, [{ on: true, trusted: false }]);
    assert.ok(!trustCalls(calls).includes("prompt"), "the on box explains the re-grant instead of prompting");
  });

  it("MD1 an unadmitted build shows no box", async (t) => {
    const { views, boxes, loads } = macRig(t, { admitted: false });
    assert.deepEqual(await views.chooseOptIn(), { ok: false, reason: "not_admitted" });
    assert.deepEqual([boxes, loads], [[], []]);
  });

  it("the page's rect becomes a top-left screen frame; invalid geometry hides", async (t) => {
    const { views, calls } = macRig(t, { on: true });
    assert.deepEqual(await views.open("t1", "app"), { ok: true });
    await views.place("t1", { x: 10, y: 20, width: 300, height: 200 });
    await views.place("t1", null);
    await views.place("t1", { x: -1, y: 0, width: 300, height: 200 });
    assert.deepEqual(calls.filter(([c]) => c === "place"), [
      ["place", "t1", { x: 110, y: 70, width: 300, height: 200 }],
      ["place", "t1", null],
      ["place", "t1", null],
    ]);
  });

  it("MD1 Turn off puts every program back", async (t) => {
    const { views, calls, held } = macRig(t, { on: true, answer: false });
    await views.open("t1", "app");
    assert.deepEqual(await views.chooseOptIn(), { ok: true, on: false });
    assert.ok(calls.some(([c]) => c === "releaseAll"));
    assert.equal(held.size, 0);
  });

  it("the host's moves, focus and minimise reach the dock; a closed window hands programs back", async (t) => {
    const { views, calls, win, state } = macRig(t, { on: true });
    await views.open("t1", "app");
    assert.equal(state.deps.host.number(), 4242);
    for (const event of ["focus", "blur", "move", "minimize", "restore"]) win.emit(event);
    win.emit("closed");
    await new Promise((resolve) => { setImmediate(resolve); });
    const order = calls.map(([c]) => c).filter((c) => c.startsWith("host") || c === "releaseAll" || c === "client-close");
    assert.deepEqual(order.slice(-7), ["hostActive", "hostInactive", "hostMoved", "hostAway", "hostBack", "releaseAll", "client-close"]);
  });

  it("MD4 a host resize asks the dock to follow, the same as a move", async (t) => {
    const { views, calls, win } = macRig(t, { on: true });
    await views.open("t1", "app");
    win.emit("resize");
    assert.deepEqual(calls.at(-1), ["hostMoved"]);
  });

  it("LB16 the follow lead is off unless ASAP_MAC_DOCK_EXTRAPOLATE says on, the same as every ASAP flag", async (t) => {
    const cases = [[undefined, false], ["", false], ["0", false], ["1", true], ["yes", true], ["true", true], ["false", true], [" 0", true]];
    for (const [value, want] of cases) {
      const env = value === undefined ? {} : { ASAP_MAC_DOCK_EXTRAPOLATE: value };
      const { views, state } = macRig(t, { on: true, env });
      await views.open("t1", "app");
      assert.equal(state.deps.extrapolate, want, `ASAP_MAC_DOCK_EXTRAPOLATE=${JSON.stringify(value)}`);
    }
  });

  it("MD11 a fixed size reaches the page as one more field on the same state event", async (t) => {
    const { views, state, win } = macRig(t, { on: true });
    await views.open("t1", "app");
    state.deps.onState("t1", "held");
    state.deps.onState("t1", "held", { fixedSize: true });
    assert.deepEqual(win.webContents.sent.filter(([channel]) => channel === "programs:state"), [
      ["programs:state", { tabId: "t1", state: "held" }],
      ["programs:state", { tabId: "t1", state: "held", fixedSize: true }],
    ]);
  });

  it("MD5 main-side triggers only: app activation and a mouse down/up on the page start a settle", async (t) => {
    const { views, calls, win, app } = macRig(t, { on: true });
    await views.open("t1", "app");
    const active = () => calls.filter(([c]) => c === "hostActive").length;
    app.emit("did-become-active");
    for (const type of ["mouseDown", "mouseUp", "mouseMove", "keyDown"]) win.webContents.emit("input-event", {}, { type });
    assert.equal(active(), 3, "activation, mouseDown, mouseUp; a move or a key is not a trigger");
    win.emit("closed");
    app.emit("did-become-active");
    assert.equal(active(), 3, "a closed window's listener leaves the app");
    assert.equal(app.listenerCount("did-become-active"), 0);
  });

  it("MD25 the dock turning itself off tells the owner in main's box, once", async (t) => {
    const told = [];
    const { views, state } = macRig(t, { on: true, tellDockOff: async () => { told.push("box"); } });
    await views.open("t1", "app");
    await state.deps.onOff();
    await state.deps.onOff();
    assert.deepEqual(told, ["box"]);
  });

  it("MD15 a box covers shown programs and uncovers them after", async (t) => {
    const { views, calls } = macRig(t, { on: true });
    await (await views.coverPanes())();
    assert.deepEqual(calls, []);
    await views.open("t1", "app");
    await (await views.coverPanes())();
    assert.deepEqual(calls.slice(-2), [["cover"], ["uncover"]]);
  });

  it("the packaged helper path leaves the asar; the real modules load on any platform", async () => {
    assert.equal(helperPathOf("/A.app/Contents/Resources/app.asar/native"), "/A.app/Contents/Resources/app.asar.unpacked/native/macDockHelper.js");
    const loaded = await macModules(path.join(__dirname, "..", "native"))();
    for (const name of ["createMacDock", "createMacDockClient", "createLaunchRecords", "dockRefusal", "readStageManager"]) assert.equal(typeof loaded[name], "function", name);
  });

  it("MD23 darwin docks only when admitted; unadmitted darwin and win32 still answer not_linux", async (t) => {
    const dir = tempDir(t);
    const configFile = path.join(dir, "desktop-config.json");
    const start = (platform, env) => startProgramViews({
      ipcMain: { handle: () => {}, on: () => {} }, app: Object.assign(new EventEmitter(), { commandLine: { getSwitchValue: () => "" } }),
      allowed: () => true, window: () => null, dialog: {}, systemApps: {}, nativeDir: dir, screen: {}, configFile, platform, env,
    });
    assert.deepEqual(await start("darwin", {}).available(), { available: false, reason: "not_linux" });
    assert.deepEqual(await start("win32", { ASAP_MAC_DOCK: "1" }).available(), { available: false, reason: "not_linux" });
    assert.deepEqual(await start("darwin", { ASAP_MAC_DOCK: "1" }).available(), { available: false, reason: "no_window" });
  });
});
