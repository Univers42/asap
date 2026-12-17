"use strict";

// The program panes' main side (ruling PH1–PH12): where programs can be shown inside ASAP, the
// channels' refusals, the page's rect turned into bounds, and the hand-back on every way out.

const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const { createProgramViews, registerProgramViewsIpc, unavailableReason } = require("../desktop-program-views");

const parseDisplay = (d) => (/^:\d+$/.test(d ?? "") ? { number: d.slice(1) } : null);

function fakeWindow() {
  const win = new EventEmitter();
  win.webContents = Object.assign(new EventEmitter(), { sent: [], send: (channel, value) => win.webContents.sent.push([channel, value]), getZoomFactor: () => 1 });
  win.getNativeWindowHandle = () => { const b = Buffer.alloc(8); b.writeUInt32LE(0x400004, 0); return b; };
  win.getContentBounds = () => ({ x: 0, y: 0, width: 1000, height: 700 });
  win.getBounds = () => ({ x: 0, y: 0, width: 1000, height: 700 });
  win.isDestroyed = () => false;
  return win;
}

function rig({ env = { DISPLAY: ":0" }, platform = "linux", ozone = "x11", connectFails = false } = {}) {
  const calls = [];
  const win = fakeWindow();
  const x11Events = [];
  const wire = {
    parseDisplay,
    connectX11: async (options) => {
      calls.push(["connect", options.display]);
      if (connectFails) throw new Error("no X server");
      return { onEvent: (fn) => x11Events.push(fn), close: () => calls.push(["x11-close"]) };
    },
  };
  const panesModule = {
    createProgramPanes: (options) => {
      calls.push(["panes", options.host, options.ownPid === process.pid]);
      options.onState("t1", "held");
      return {
        open: async (tabId, appId) => { calls.push(["open", tabId, appId]); return { ok: true }; },
        place: async (tabId, bounds) => calls.push(["place", tabId, bounds]),
        close: async (tabId) => { calls.push(["close", tabId]); return { closing: true }; },
        focus: async (tabId) => { calls.push(["focus", tabId]); return true; },
        releaseAll: async () => calls.push(["releaseAll"]),
      };
    },
  };
  const views = createProgramViews({ window: () => win, systemApps: {}, scaleOf: () => 1, wire, panesModule, platform, ozone, env });
  return { views, calls, win };
}

describe("where programs can be shown inside ASAP (PH1)", () => {
  it("needs Linux, ASAP on X11 and a local display", () => {
    const at = (platform, ozone, env) => unavailableReason({ platform, ozone, env, parseDisplay });
    assert.equal(at("darwin", "", { DISPLAY: ":0" }), "not_linux");
    assert.equal(at("win32", "", {}), "not_linux");
    assert.equal(at("linux", "wayland", { DISPLAY: ":0" }), "wayland");
    assert.equal(at("linux", "", { DISPLAY: ":0", WAYLAND_DISPLAY: "wayland-0" }), "wayland");
    assert.equal(at("linux", "x11", { DISPLAY: ":0", WAYLAND_DISPLAY: "wayland-0" }), null, "ASAP forced onto X11 on a Wayland session can hold");
    assert.equal(at("linux", "x11", { DISPLAY: "remote:0" }), "no_display");
    assert.equal(at("linux", "x11", { DISPLAY: ":0" }), null);
  });

  it("answers unavailable without connecting anywhere else, and says why", async () => {
    const mac = rig({ platform: "darwin" });
    assert.deepEqual(await mac.views.available(), { available: false, reason: "not_linux" });
    assert.deepEqual(await mac.views.open("t1", "d0123456789abcdef"), { ok: false, reason: "not_available" });
    assert.deepEqual(mac.calls, []);
    const broken = rig({ connectFails: true });
    assert.deepEqual(await broken.views.available(), { available: false, reason: "x11_failed" });
  });

  it("connects once, on the first ask, with ASAP's own window as the host", async () => {
    const { views, calls } = rig();
    assert.deepEqual(calls, [], "nothing at start-up");
    assert.deepEqual(await views.available(), { available: true });
    await views.available();
    assert.deepEqual(calls, [["connect", ":0"], ["panes", 0x400004, true]]);
  });
});

describe("the channels", () => {
  it("refuses a sender that is not ASAP's page, and a malformed tab or app id", async () => {
    const handlers = new Map();
    const ipcMain = { handle: (name, fn) => handlers.set(name, fn), on: (name, fn) => handlers.set(name, fn) };
    const { views, calls } = rig();
    registerProgramViewsIpc(ipcMain, views, (event) => event.ok === true);
    assert.deepEqual(await handlers.get("programs:open")({ ok: false }, "t1", "d0123456789abcdef"), { ok: false, reason: "not_available" });
    assert.deepEqual(await handlers.get("programs:available")({ ok: false }), { available: false, reason: "refused" });
    assert.deepEqual(await handlers.get("programs:open")({ ok: true }, "../x", "d0123456789abcdef"), { ok: false, reason: "not_available" });
    assert.deepEqual(await handlers.get("programs:open")({ ok: true }, "t1", 42), { ok: false, reason: "not_available" });
    assert.deepEqual(await handlers.get("programs:open")({ ok: true }, "t1", "x".repeat(65)), { ok: false, reason: "not_available" });
    assert.ok(!calls.some(([name]) => name === "open"));
    assert.deepEqual(await handlers.get("programs:open")({ ok: true }, "t1", "d0123456789abcdef"), { ok: true });
  });

  it("turns the page's rect into bounds, and anything malformed into a hide", async () => {
    const { views, calls } = rig();
    await views.open("t1", "d0123456789abcdef");
    await views.place("t1", { x: 10.4, y: 20, width: 300, height: 200 });
    await views.place("t1", { x: 10, y: 20, width: 5, height: 5 });
    await views.place("t1", "everything");
    await views.place("t1", null);
    const places = calls.filter(([name]) => name === "place").map(([, , bounds]) => bounds);
    assert.deepEqual(places, [{ x: 10, y: 20, width: 300, height: 200 }, null, null, null]);
  });

  it("relays the program's state to the page and closes through the panes", async () => {
    const { views, win } = rig();
    await views.open("t1", "d0123456789abcdef");
    assert.deepEqual(win.webContents.sent, [["programs:state", { tabId: "t1", state: "held" }]]);
    assert.deepEqual(await views.close("t1"), { closing: true });
    assert.equal(await views.focus("t1"), true);
    assert.equal(await views.focus("../x"), false);
  });

  it("asks for focus only for ASAP's page, and never connects to do it", async () => {
    const { views, calls } = rig();
    const handlers = new Map();
    registerProgramViewsIpc({ handle: (n, fn) => handlers.set(n, fn), on: (n, fn) => handlers.set(n, fn) }, views, (event) => event.ok);
    assert.equal(await handlers.get("programs:focus")({ ok: true }, "t1"), false, "nothing connected yet");
    await views.open("t1", "d0123456789abcdef");
    assert.equal(await handlers.get("programs:focus")({ ok: false }, "t1"), false);
    assert.equal(await handlers.get("programs:focus")({ ok: true }, "t1"), true);
    assert.deepEqual(calls.filter(([n]) => n === "focus"), [["focus", "t1"]]);
  });
});

describe("every way out hands the programs back (PH9)", () => {
  it("on a reload or crash of the page, and on the window closing", async () => {
    const { views, calls, win } = rig();
    await views.available();
    win.webContents.emit("did-start-navigation", { isMainFrame: true, isSameDocument: true });
    win.webContents.emit("did-start-navigation", { isMainFrame: false, isSameDocument: false });
    assert.equal(calls.filter(([n]) => n === "releaseAll").length, 0, "an in-page navigation or a subframe keeps them");
    win.webContents.emit("did-start-navigation", { isMainFrame: true, isSameDocument: false });
    win.webContents.emit("render-process-gone", {}, { reason: "crashed" });
    win.emit("closed");
    await new Promise((r) => setImmediate(r));
    assert.equal(calls.filter(([n]) => n === "releaseAll").length, 3);
    assert.ok(calls.some(([n]) => n === "x11-close"));
  });
});
