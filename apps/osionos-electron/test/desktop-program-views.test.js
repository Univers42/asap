"use strict";

// The program panes' main side (ruling PH1–PH12): where programs can be shown inside ASAP, the
// channels' refusals, the page's rect turned into bounds, and the hand-back on every way out.

const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const fs = require("node:fs");
const path = require("node:path");
const { createProgramViews, registerProgramViewsIpc, startProgramViews, unavailableReason } = require("../desktop-program-views");

const parseDisplay = (d) => (/^:\d+$/.test(d ?? "") ? { number: d.slice(1) } : null);

const session = { DISPLAY: ":0", XDG_SESSION_TYPE: "x11" };
const enabled = { ...session, ASAP_PROGRAM_PANES: "1" };
const xError = "/tmp/.X11-unix/X0 cookie 0x400004";

function tempDir(t) {
  const dir = fs.mkdtempSync(path.join(require("node:os").tmpdir(), "program-views-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function fakeWindow() {
  const win = new EventEmitter();
  win.webContents = Object.assign(new EventEmitter(), { sent: [], send: (channel, value) => win.webContents.sent.push([channel, value]), getZoomFactor: () => 1 });
  win.getNativeWindowHandle = () => { const b = Buffer.alloc(8); b.writeUInt32LE(0x400004, 0); return b; };
  win.getContentBounds = () => ({ x: 0, y: 0, width: 1000, height: 700 });
  win.getBounds = () => ({ x: 0, y: 0, width: 1000, height: 700 });
  win.isDestroyed = () => false;
  return win;
}

function rig({ env = enabled, configFile, platform = "linux", ozone = "x11", wm = "KWin", failOnce = false, openFails = false, release, held = ["t1"] } = {}) {
  const calls = [];
  const win = fakeWindow();
  const x11Events = [];
  const wire = {
    parseDisplay,
    connectX11: async (options) => {
      calls.push(["connect", options.display]);
      if (failOnce && calls.length === 1) throw new Error(xError);
      return { onEvent: (fn) => x11Events.push(fn), close: () => calls.push(["x11-close"]) };
    },
  };
  async function open(tabId, appId) {
    calls.push(["open", tabId, appId]);
    if (openFails) throw new Error(xError);
    return { ok: true };
  }
  const panesModule = {
    readWindowManager: async () => wm,
    createProgramPanes: (options) => {
      calls.push(["panes", options.host, options.ownPid === process.pid]);
      options.onState("t1", "held");
      return {
        open,
        place: async (tabId, bounds) => calls.push(["place", tabId, bounds]),
        close: async (tabId) => { calls.push(["close", tabId]); return { closing: true }; },
        releaseAll: async () => { calls.push(["releaseAll"]); return release; },
        held: () => held,
      };
    },
  };
  const options = { window: () => win, systemApps: {}, scaleOf: () => 1, wire, panesModule, platform, ozone, env, configFile };
  return { views: createProgramViews(options), calls, win, options, drop: () => x11Events.at(-1)({ type: "closed" }) };
}

describe("where programs can be shown inside ASAP (PH1)", () => {
  it("PP16 defaults off without connecting and gives the environment priority over config", async (t) => {
    const configFile = path.join(tempDir(t), "desktop-config.json");
    const checkOff = async (env) => {
      const { views, calls } = rig({ env, configFile });
      assert.deepEqual(await views.available(), { available: false, reason: "off" });
      assert.deepEqual(await views.open("t1", "app"), { ok: false, reason: "not_available" });
      assert.deepEqual(calls, []);
    };
    await checkOff({});
    await checkOff(session);
    assert.deepEqual(await rig({ env: enabled, configFile }).views.available(), { available: true });
    fs.writeFileSync(configFile, JSON.stringify({ programPanes: true }));
    assert.deepEqual(await rig({ env: session, configFile }).views.available(), { available: true });
    await checkOff({ ...session, ASAP_PROGRAM_PANES: "0" });
  });

  it("PP12 requires Linux, a native X11 session and a local display, in order", () => {
    const rows = [
      ["darwin", "wayland", { WAYLAND_DISPLAY: "wayland-0" }, "not_linux"],
      ["win32", "", {}, "not_linux"],
      ["linux", "x11", { ...session, WAYLAND_DISPLAY: "wayland-0" }, "wayland"],
      ["linux", "", { WAYLAND_DISPLAY: "" }, "wayland"],
      ["linux", "wayland", {}, "wayland"],
      ["linux", "x11", { DISPLAY: ":0" }, "not_x11_session"],
      ["linux", "x11", { XDG_SESSION_TYPE: "wayland" }, "not_x11_session"],
      ["linux", "", { XDG_SESSION_TYPE: "x11" }, "no_display"],
      ["linux", "x11", { ...session, DISPLAY: "remote:0" }, "no_display"],
      ["linux", "x11", session, null],
    ];
    for (const [platform, ozone, env, reason] of rows) {
      assert.equal(unavailableReason({ platform, ozone, env, parseDisplay }), reason, JSON.stringify(env));
    }
  });
});

describe("window manager checks", () => {
  it("PP12 closes X before creating panes for an unmeasured window manager or focus policy", async (t) => {
    const home = tempDir(t);
    const dir = path.join(home, ".config");
    fs.mkdirSync(dir);
    const rows = [
      [null, null, "no_wm"],
      ["Mutter", null, "wm_not_measured"],
      ["KWin", null, null],
      ["KWin", "[Windows]\nOther=1\n[Mouse]\nFocusPolicy=Other", null],
      ["KWin", "[Windows]\nFocusPolicy=ClickToFocus", null],
      ["KWin", "[Windows]\nFocusPolicy=FocusFollowsMouse", "focus_policy_not_measured"],
    ];
    for (const [wm, contents, reason] of rows) {
      if (contents !== null) fs.writeFileSync(path.join(dir, "kwinrc"), contents);
      const { views, calls } = rig({ wm, env: { ...enabled, XDG_CONFIG_HOME: dir, HOME: dir } });
      assert.deepEqual(await views.available(), reason ? { available: false, reason } : { available: true }, contents);
      assert.deepEqual(calls.map(([name]) => name), ["connect", reason ? "x11-close" : "panes"]);
    }
    const fallback = rig({ env: { ...enabled, HOME: home } });
    assert.equal((await fallback.views.available()).reason, "focus_policy_not_measured");
  });
});

describe("connecting on demand", () => {
  it("answers unavailable without connecting anywhere else, and says why", async () => {
    const mac = rig({ platform: "darwin" });
    assert.deepEqual(await mac.views.available(), { available: false, reason: "not_linux" });
    assert.deepEqual(await mac.views.open("t1", "d0123456789abcdef"), { ok: false, reason: "not_available" });
    assert.deepEqual(mac.calls, []);
  });

  it("PP3 PP11 hides X details after a failed connection and retries on the next ask", async (t) => {
    const log = t.mock.method(console, "error", () => {});
    const { views, calls } = rig({ failOnce: true });
    const answer = await views.available();
    assert.deepEqual(answer, { available: false, reason: "x11_failed" });
    assert.doesNotMatch(answer.reason, /\/|0x|X0/);
    assert.ok(log.mock.calls[0].arguments.includes(xError));
    assert.deepEqual(await views.available(), { available: true });
    assert.deepEqual(calls.map(([name]) => name), ["connect", "connect", "panes"]);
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
  it("PP11 refuses a sender that is not ASAP's page, and a malformed tab or app id", async () => {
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

  it("PP11 logs X details in main and returns only x11_failed when opening fails", async (t) => {
    const log = t.mock.method(console, "error", () => {});
    const { views } = rig({ openFails: true });
    assert.deepEqual(await views.open("t1", "app"), { ok: false, reason: "x11_failed" });
    assert.ok(log.mock.calls[0].arguments.includes(xError));
  });
});

describe("pane placement and controls", () => {
  it("PP11 turns the page's rect into bounds and places null for malformed or non-finite rects", async () => {
    const { views, calls } = rig();
    await views.open("t1", "d0123456789abcdef");
    const rect = { x: 10.4, y: 20, width: 300, height: 200 };
    await views.place("t1", rect);
    assert.deepEqual(calls.at(-1), ["place", "t1", { x: 10, y: 20, width: 300, height: 200 }]);
    const invalid = [
      { ...rect, x: NaN }, { ...rect, height: Infinity }, { ...rect, y: "20" },
      { x: 10, y: 20, width: 300 }, { ...rect, width: -1 }, { ...rect, height: -1 },
      { ...rect, width: 5, height: 5 }, "everything", null,
    ];
    for (const value of invalid) {
      await views.place("t1", value);
      assert.deepEqual(calls.pop(), ["place", "t1", null]);
    }
  });

  it("relays the program's state to the page and closes through the panes", async () => {
    const { views, win } = rig();
    await views.open("t1", "d0123456789abcdef");
    assert.deepEqual(win.webContents.sent, [["programs:state", { tabId: "t1", state: "held" }]]);
    assert.deepEqual(await views.close("t1"), { closing: true });
  });

  it("PP7h registers no programs:focus handler", () => {
    const handlers = new Map();
    registerProgramViewsIpc({ handle: (n, fn) => handlers.set(n, fn), on: (n, fn) => handlers.set(n, fn) }, rig().views, () => true);
    assert.equal(handlers.has("programs:focus"), false);
  });
});

async function quitRig(release, held) {
  const { options, calls, win } = rig({ release, held });
  const app = new EventEmitter();
  app.commandLine = { getSwitchValue: () => "x11" };
  const quit = () => app.emit("will-quit", { preventDefault: () => calls.push(["prevent"]) });
  app.quit = () => { calls.push(["quit"]); quit(); };
  const ipcMain = { handle() {}, on() {} };
  const views = await startProgramViews({ ...options, app, ipcMain, quitBoundMs: 10 });
  await views.available();
  calls.length = 0;
  return { calls, quit, win };
}

describe("every way out hands the programs back (PH9)", () => {
  it("PP3 keeps one listener per window after two reconnects", async () => {
    const { views, calls, win, drop } = rig();
    await views.available();
    for (let i = 0; i < 2; i++) {
      drop();
      assert.deepEqual(await views.available(), { available: true });
    }
    assert.equal(calls.filter(([name]) => name === "connect").length, 3);
    assert.equal(win.webContents.listenerCount("render-process-gone"), 1);
    assert.equal(win.webContents.listenerCount("did-start-navigation"), 1);
    assert.equal(win.listenerCount("closed"), 1);
    win.webContents.emit("render-process-gone");
    assert.equal(calls.filter(([name]) => name === "releaseAll").length, 1);
  });

  it("PP3 on a reload or crash of the page, and on the window closing", async () => {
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

describe("quitting with a release pending", () => {
  it("PP3 bounds a stalled release, closes X and lets the second will-quit through", async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const { calls, quit } = await quitRig(new Promise(() => {}));
    quit();
    assert.deepEqual(calls, [["prevent"]]);
    t.mock.timers.tick(9);
    await new Promise(setImmediate);
    assert.deepEqual(calls, [["prevent"], ["releaseAll"]]);
    t.mock.timers.tick(1);
    await new Promise(setImmediate);
    assert.deepEqual(calls, [["prevent"], ["releaseAll"], ["x11-close"], ["quit"]]);
  });

  it("PP3 a quit with no program held passes straight through, so no other will-quit handler runs twice", async () => {
    const { calls, quit } = await quitRig(Promise.resolve(), []);
    quit();
    await new Promise(setImmediate);
    assert.deepEqual(calls, []);
  });

  it("PP3 waits for an in-flight window release and quits as soon as it finishes", async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    let finish;
    const { calls, quit, win } = await quitRig(new Promise((resolve) => { finish = resolve; }));
    win.emit("closed");
    await new Promise(setImmediate);
    quit();
    await new Promise(setImmediate);
    assert.deepEqual(calls, [["releaseAll"], ["prevent"]]);
    finish();
    await new Promise(setImmediate);
    assert.deepEqual(calls, [["releaseAll"], ["prevent"], ["x11-close"], ["quit"]]);
  });
});
