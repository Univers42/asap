"use strict";
// startWebTab is main's one call for the web tab (BD6 gate, C12 channels), and the tabs follow
// whichever main window they open in without main attaching them (BD13).

const { describe, it, after } = require("node:test");
const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { createBrowserTabs } = require("../desktop-browser");
const { startWebTab } = require("../desktop-browser-ipc");
const { fakeSession, fakeViewClass, fakeWindow } = require("./support/fake-browser");
const { createFakeClock } = require("./support/fake-clock");

const HISTORY_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), "web-tab-history-"));
after(() => fs.rmSync(HISTORY_ROOT, { recursive: true, force: true }));

const RECT = { x: 10, y: 40, width: 800, height: 600 };

function started(gate, allowed = () => true) {
  const handles = {};
  const ons = {};
  const ipcMain = { handle: (name, fn) => { handles[name] = fn; }, on: (name, fn) => { ons[name] = fn; } };
  const ses = fakeSession();
  const { View, made } = fakeViewClass();
  let current = fakeWindow();
  const clock = createFakeClock(1000);
  const tabs = startWebTab({
    edition: "full", remote: false, noSandbox: false, ...gate, ipcMain, allowed,
    mainWindow: () => current, session: { fromPartition: () => ses }, shell: { openExternal() {} },
    app: new EventEmitter(), historyDir: path.join(HISTORY_ROOT, String(clock.now())), profile: "local", View, now: clock.now, timers: clock, resolveHost: async () => ({ endpoints: [] }), networkInterfaces: () => ({}), platform: "linux",
  });
  const swap = () => { current = fakeWindow(); return current; };
  return { tabs, handles, ons, made, win: () => current, swap };
}

describe("startWebTab", () => {
  for (const [name, gate] of [["a remote profile", { remote: true }], ["--no-sandbox", { noSandbox: true }], ["an unhardened edition", { edition: "web" }]]) {
    it(`makes nothing and answers no channel under ${name} (BD6)`, () => {
      const s = started(gate);
      assert.equal(s.tabs, null);
      assert.deepEqual([...Object.keys(s.handles), ...Object.keys(s.ons)], []);
    });
  }

  it("registers the seven channels, the history's four and the suggestions' two behind the sender check (C12)", async () => {
    const s = started({}, () => false);
    assert.deepEqual(Object.keys(s.handles), ["suggest:query", "history:snapshot", "history:clear", "history:forget", "history:user", "browser:open", "browser:open-link", "browser:search", "browser:preview", "browser:preview-refresh"]);
    assert.deepEqual(Object.keys(s.ons).sort(), ["browser:act", "browser:close", "browser:place", "suggest:cancel"]);
    assert.deepEqual(await s.handles["browser:open"]({}, "t1", "example.com"), { ok: false, reason: "off" });
    assert.equal(s.made.length, 0);
  });

  it("opens through the channel for an allowed sender, into the main window", async () => {
    const s = started({});
    assert.deepEqual(await s.handles["browser:open"]({}, "t1", "example.com"), { ok: true, url: "https://example.com/" });
    assert.deepEqual(s.win().children, [s.made[0]]);
  });

  it("sends the app a visit the tab's view commits (ADR 0114 LS10, LS14)", async () => {
    const s = started({});
    await s.handles["history:user"]({}, "u1");
    await s.handles["browser:open"]({}, "t1", "example.com");
    const visits = s.win().webContents.sent.filter((m) => m.channel === "history:visit");
    assert.deepEqual(visits.map((m) => m.payload.url), ["https://example.com/"]);
  });
});

describe("the tabs attach themselves (BD13)", () => {
  it("keeps attach out of the public surface", () => {
    assert.equal(startWebTab.length, 1);
    assert.equal(started({}).tabs.attach, undefined);
    assert.equal(typeof createBrowserTabs, "function");
  });

  it("follow the window the first open landed in, once", async () => {
    const s = started({});
    await s.tabs.open("t1", "example.com");
    await s.tabs.open("t2", "example.org");
    assert.equal(s.win().listenerCount("closed"), 1);
    assert.equal(s.win().webContents.listenerCount("render-process-gone"), 1);
    s.tabs.place("t1", RECT);
    s.win().webContents.emit("did-start-navigation", { isMainFrame: true, isSameDocument: false });
    assert.equal(s.made[0].visible, false);
  });

  it("follow a new main window after the old one closed", async () => {
    const s = started({});
    await s.tabs.open("t1", "example.com");
    s.win().emit("closed");
    assert.equal(s.made[0].webContents.closed, true);
    const next = s.swap();
    await s.tabs.open("t1", "example.com");
    assert.deepEqual(next.children, [s.made[1]]);
    s.tabs.place("t1", RECT);
    next.webContents.emit("render-process-gone", {}, { reason: "crashed" });
    assert.equal(s.made[1].visible, false);
    next.emit("closed");
    assert.equal(s.made[1].webContents.closed, true);
  });
});
