"use strict";

// PP16 and ZF-12: programs open inside ASAP only once the owner turned it on in main's own box, the
// choice lives in an owner-only file, and nothing of X is loaded or dialled before that.

const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const fs = require("node:fs");
const path = require("node:path");
const { registerProgramViewsIpc, startProgramViews } = require("../desktop-program-views");
const { assertOwnerOnly } = require("./owner-only");
const { session, tempDir, rig } = require("./support/program-views-rig");

const OFF = { available: false, reason: "off" };
// D3: a release that has not admitted the gate says so, so the page drops a switch that does nothing.
const NOT_ADMITTED = { available: false, reason: "not_admitted" };
const choose = (optInFile, on) => fs.writeFileSync(optInFile, JSON.stringify({ on }));

// The rig builds an admitted gate by default; `admitted: false` is a release that has not admitted it.
function optInRig(t, { answer = true, admitted = true, ...more } = {}) {
  const dir = tempDir(t);
  const configFile = path.join(dir, "desktop-config.json");
  if (admitted) fs.writeFileSync(configFile, JSON.stringify({ programPanesAdmitted: true }));
  const boxes = [];
  const confirmOptIn = async () => { boxes.push("box"); return typeof answer === "function" ? answer() : answer; };
  const optInFile = path.join(dir, "files-edition", "program-panes.json");
  return { ...rig({ env: session, optInFile, confirmOptIn, configFile, ...more }), boxes, optInFile, dir };
}

describe("the owner's choice (PP16)", () => {
  it("PP16 a fresh profile reports off, loads no X module and dials nothing", async (t) => {
    const { views, calls, loads, boxes } = optInRig(t);
    assert.deepEqual(await views.available(), OFF);
    assert.deepEqual(await views.open("t1", "app"), { ok: false, reason: "not_available" });
    assert.deepEqual([calls, loads, boxes], [[], [], []]);
  });

  it("PP16 the owner's file beats the shipped config, and the environment beats both", async (t) => {
    const { views, optInFile, options } = optInRig(t);
    fs.writeFileSync(options.configFile, JSON.stringify({ programPanesAdmitted: true, programPanes: true }));
    fs.mkdirSync(path.dirname(optInFile));
    choose(optInFile, false);
    assert.deepEqual(await views.available(), OFF);
    fs.writeFileSync(options.configFile, JSON.stringify({ programPanesAdmitted: true, programPanes: false }));
    choose(optInFile, true);
    assert.deepEqual(await views.available(), { available: true });
    const forcedOff = optInRig(t, { env: { ...session, ASAP_PROGRAM_PANES: "0" } });
    fs.mkdirSync(path.dirname(forcedOff.optInFile));
    choose(forcedOff.optInFile, true);
    assert.deepEqual(await forcedOff.views.available(), OFF);
  });

  it("PP16 Turn on is kept owner-only and takes effect without a restart", async (t) => {
    const { views, optInFile, boxes } = optInRig(t, { answer: true });
    assert.deepEqual(await views.available(), OFF);
    assert.deepEqual(await views.chooseOptIn(), { ok: true, on: true });
    assert.deepEqual(JSON.parse(fs.readFileSync(optInFile, "utf8")), { on: true });
    assertOwnerOnly(optInFile);
    assert.deepEqual(await views.available(), { available: true });
    assert.equal(boxes.length, 1);
  });

  it("PP16 Keep off hands every program back and closes X", async (t) => {
    const { views, calls, optInFile } = optInRig(t, { answer: false });
    fs.mkdirSync(path.dirname(optInFile));
    choose(optInFile, true);
    assert.deepEqual(await views.available(), { available: true });
    calls.length = 0;
    assert.deepEqual(await views.chooseOptIn(), { ok: true, on: false });
    assert.deepEqual(calls, [["releaseAll"], ["x11-close"]]);
    assert.deepEqual(await views.available(), OFF);
  });

  it("PP16 two asks at once show one box and get one answer", async (t) => {
    let say;
    const { views, boxes } = optInRig(t, { answer: () => new Promise((resolve) => { say = resolve; }) });
    const first = views.chooseOptIn();
    const second = views.chooseOptIn();
    await new Promise(setImmediate);
    say(true);
    assert.deepEqual(await Promise.all([first, second]), [{ ok: true, on: true }, { ok: true, on: true }]);
    assert.equal(boxes.length, 1);
    const third = views.chooseOptIn();
    await new Promise(setImmediate);
    assert.equal(boxes.length, 2, "a settled box lets the next ask show its own");
    say(false);
    assert.deepEqual(await third, { ok: true, on: false });
  });

  it("PP16 a session that can never hold a program shows no box", async (t) => {
    for (const [platform, ozone, env, reason] of [["darwin", "", {}, "not_linux"], ["linux", "wayland", session, "wayland"], ["linux", "x11", { DISPLAY: ":0" }, "not_x11_session"]]) {
      const { views, boxes, optInFile } = optInRig(t, { platform, ozone, env });
      assert.deepEqual(await views.chooseOptIn(), { ok: false, reason });
      assert.deepEqual(await views.available(), { available: false, reason }, "never offered a switch that cannot work");
      assert.deepEqual([boxes, fs.existsSync(optInFile)], [[], false]);
    }
  });

  it("PP16 a choice that cannot be kept says so and changes nothing", async (t) => {
    const { views, optInFile } = optInRig(t, { answer: true });
    fs.writeFileSync(path.dirname(optInFile), "a file where the folder goes");
    t.mock.method(console, "error", () => {});
    assert.deepEqual(await views.chooseOptIn(), { ok: false, reason: "not_saved", on: false });
    assert.deepEqual(await views.available(), OFF);
  });

  it("PP16 a release that has not admitted the gate shows no box and ignores the owner's file", async (t) => {
    const { views, boxes, optInFile, calls, loads } = optInRig(t, { admitted: false });
    assert.deepEqual(await views.chooseOptIn(), { ok: false, reason: "not_admitted" });
    assert.deepEqual([boxes, fs.existsSync(optInFile)], [[], false]);
    fs.mkdirSync(path.dirname(optInFile));
    choose(optInFile, true);
    assert.deepEqual(await views.available(), NOT_ADMITTED, "an opt-in file from an admitted build turns nothing on");
    assert.deepEqual([calls, loads], [[], []]);
  });

  it("PP16 the developer's variable admits the box without a shipped flag", async (t) => {
    const { views, boxes } = optInRig(t, { admitted: false, env: { ...session, ASAP_PROGRAM_PANES: "0" } });
    assert.deepEqual(await views.chooseOptIn(), { ok: true, on: false });
    assert.equal(boxes.length, 1);
  });

  it("PP16 a refused sender gets no box", async (t) => {
    const handlers = new Map();
    const { views, boxes } = optInRig(t);
    registerProgramViewsIpc({ handle: (n, fn) => handlers.set(n, fn), on: (n, fn) => handlers.set(n, fn) }, views, () => false);
    assert.deepEqual(await handlers.get("programs:chooseOptIn")({}), { ok: false, reason: "refused" });
    assert.deepEqual(boxes, []);
  });
});

// Stubs in a native folder of their own: evaluating one records it, so an import shows.
function stubNative(dir) {
  fs.writeFileSync(path.join(dir, "x11Wire.mjs"), [
    "globalThis.zf12Loaded.push(\"x11Wire\");",
    "export const parseDisplay = (d) => (d === \":0\" ? { number: \"0\" } : null);",
    "export async function connectX11() { globalThis.zf12Loaded.push(\"connect\"); return { onEvent() {}, close() {} }; }",
  ].join("\n"));
  fs.writeFileSync(path.join(dir, "programPanes.mjs"), [
    "globalThis.zf12Loaded.push(\"programPanes\");",
    "export const readWindowManager = async () => \"KWin\";",
    "export const createProgramPanes = () => ({ releaseAll: async () => {}, held: () => [] });",
  ].join("\n"));
}

describe("zero footprint until asked (ZF-12)", () => {
  it("ZF-12 an unadmitted release answers not_admitted through IPC and imports nothing", async (t) => {
    globalThis.zf12Loaded = [];
    t.after(() => { delete globalThis.zf12Loaded; });
    const { options, optInFile, dir } = optInRig(t, { admitted: false });
    const nativeDir = path.join(dir, "native");
    fs.mkdirSync(nativeDir);
    stubNative(nativeDir);
    const handlers = new Map();
    const app = Object.assign(new EventEmitter(), { commandLine: { getSwitchValue: () => "x11" } });
    startProgramViews({ ...options, modules: undefined, nativeDir, optInFile, dialog: { showMessageBox: async () => ({ response: 1 }) }, app,
      allowed: () => true, ipcMain: { handle: (n, fn) => handlers.set(n, fn), on: (n, fn) => handlers.set(n, fn) }, screen: {} });
    assert.deepEqual(await handlers.get("programs:chooseOptIn")({}), { ok: false, reason: "not_admitted" });
    assert.deepEqual(await handlers.get("programs:available")({}), NOT_ADMITTED);
    assert.deepEqual(globalThis.zf12Loaded, []);
  });

  it("ZF-12 starting imports neither X module and opens no connection; the first ask after Turn on does", async (t) => {
    globalThis.zf12Loaded = [];
    t.after(() => { delete globalThis.zf12Loaded; });
    const { options, optInFile, dir } = optInRig(t);
    const nativeDir = path.join(dir, "native");
    fs.mkdirSync(nativeDir);
    stubNative(nativeDir);
    const handlers = new Map();
    const app = Object.assign(new EventEmitter(), { commandLine: { getSwitchValue: () => "x11" } });
    const dialog = { showMessageBox: async () => ({ response: 1 }) };
    const views = startProgramViews({ ...options, modules: undefined, nativeDir, optInFile, dialog, app, allowed: () => true,
      ipcMain: { handle: (n, fn) => handlers.set(n, fn), on: (n, fn) => handlers.set(n, fn) }, screen: {} });
    assert.deepEqual(globalThis.zf12Loaded, [], "nothing at launch");
    assert.deepEqual(await handlers.get("programs:available")({}), OFF);
    assert.deepEqual(globalThis.zf12Loaded, [], "nothing while off");
    assert.deepEqual(await handlers.get("programs:chooseOptIn")({}), { ok: true, on: true });
    assert.deepEqual(globalThis.zf12Loaded, [], "the box alone loads nothing");
    assert.deepEqual(await views.available(), { available: true });
    assert.deepEqual([...globalThis.zf12Loaded].sort(), ["connect", "programPanes", "x11Wire"]);
  });
});

describe("the files edition", () => {
  it("gives the program views a file to keep the owner's answer in", () => {
    const source = fs.readFileSync(path.join(__dirname, "..", "desktop-files-edition.js"), "utf8");
    const at = source.indexOf("startProgramViews(");
    assert.match(source.slice(at, source.indexOf("\n", at)), /optInFile: path\.join\(userDataDir, "files-edition", "program-panes\.json"\)/);
  });
});
