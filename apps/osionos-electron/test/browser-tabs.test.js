"use strict";
// The web tabs main keeps (ADR 0111 BD3, BD6, BD13, WM1-WM4) and the IPC contract of 2026-12-14,
// against fake electron pieces and a manual clock.

const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { MAX_LIVE, IDLE_MS, WEB_IDLE_MS } = require("../desktop-browser");
const { registerBrowserIpc, webTabFor } = require("../desktop-browser-ipc");
const { fakeEvent } = require("./support/fake-browser");
const { world } = require("./support/browser-world");

const RECT = { x: 10, y: 40, width: 800, height: 600 };

describe("createBrowserTabs", () => {
  it("makes no view and no partition until the first open (WM1)", async () => {
    const w = world();
    assert.equal(w.made.length, 0);
    assert.deepEqual(w.asked, []);
    w.tabs.place("t1", RECT);
    w.tabs.act("t1", "reload");
    w.tabs.close("t1");
    assert.equal(w.made.length, 0);
    assert.deepEqual(w.asked, []);
  });

  it("answers a bad address or tab id without making anything", async () => {
    const w = world();
    assert.deepEqual(await w.tabs.open("t1", "file:///etc/passwd"), { ok: false, reason: "refused-scheme" });
    assert.deepEqual(await w.tabs.open("t1", "   "), { ok: false, reason: "not-an-address" });
    assert.deepEqual(await w.tabs.open("t1", "a".repeat(3000)), { ok: false, reason: "too-long" });
    for (const id of ["", "has space", "a/b", "x".repeat(129), 7, null]) {
      assert.deepEqual(await w.tabs.open(id, "example.com"), { ok: false, reason: "off" }, String(id));
    }
    assert.equal(w.made.length, 0);
  });

  it("opens a sandboxed view in the partition, hidden until placed (WM1, BD3)", async () => {
    const w = world();
    assert.deepEqual(await w.tabs.open("t1", "example.com"), { ok: true, url: "https://example.com/" });
    assert.equal(w.made.length, 1);
    const view = w.made[0];
    const prefs = view.options.webPreferences;
    assert.equal(prefs.session, w.ses);
    assert.deepEqual({ ...prefs, session: null }, { session: null, sandbox: true, contextIsolation: true, nodeIntegration: false, spellcheck: false, webviewTag: false, safeDialogs: true });
    assert.equal(view.visible, false);
    assert.deepEqual(w.win.children, [view]);
    assert.deepEqual(view.webContents.loads, ["https://example.com/"]);
    await w.tabs.open("t1", "https://other.example/");
    assert.equal(w.made.length, 1);
    assert.deepEqual(view.webContents.loads, ["https://example.com/", "https://other.example/"]);
  });

  it("G2-22: the view paints the web's white itself, so a see-through main window does not show through a page", async () => {
    const w = world();
    await w.tabs.open("t1", "example.com");
    assert.equal(w.made[0].background, "#ffffff", "six hex digits: no alpha channel");
  });

  it("answers off when the partition's proxy step fails, and retries on the next open", async () => {
    const w = world({ proxy: "PROXY corp:8080" });
    const setProxy = w.ses.setProxy;
    w.ses.setProxy = async () => { throw new Error("refused"); };
    assert.deepEqual(await w.tabs.open("t1", "example.com"), { ok: false, reason: "off" });
    assert.equal(w.made.length, 0);
    w.ses.setProxy = setProxy;
    assert.deepEqual(await w.tabs.open("t1", "example.com"), { ok: true, url: "https://example.com/" });
    assert.equal(w.asked.length, 2);
  });

  it("holds the only loadURL in one load that checks the address first (BD3)", () => {
    const source = fs.readFileSync(path.join(__dirname, "..", "desktop-browser.js"), "utf8");
    assert.equal(source.split("loadURL(").length - 1, 1);
    assert.equal(fs.readFileSync(path.join(__dirname, "..", "desktop-browser-view.js"), "utf8").includes("loadURL("), false);
    const load = /function load\([^)]*\) \{[\s\S]*?\n\}/u.exec(source)[0];
    assert.ok(load.indexOf("isBrowsableUrl(") < load.indexOf("loadURL("), load);
  });

  it("places, hides below 200x120, and hands focus back on hide", async () => {
    const w = world();
    await w.tabs.open("t1", "example.com");
    const view = w.made[0];
    w.tabs.place("t1", RECT);
    assert.deepEqual(view.bounds, RECT);
    assert.equal(view.visible, true);
    view.webContents.focused = true;
    w.tabs.place("t1", { ...RECT, width: 199 });
    assert.equal(view.visible, false);
    assert.equal(w.win.webContents.focused, true);
    w.tabs.place("t1", RECT);
    w.tabs.place("t1", null);
    assert.equal(view.visible, false);
  });

  it("drives the view's history and opens the system browser on external", async () => {
    const w = world();
    await w.tabs.open("t1", "example.com");
    const wc = w.made[0].webContents;
    for (const action of ["back", "forward", "reload", "stop", "external", "nonsense"]) w.tabs.act("t1", action);
    assert.deepEqual([wc.navigationHistory.back, wc.navigationHistory.forward, wc.reloads, wc.stops], [1, 0, 1, 1]);
    assert.deepEqual(w.opened, ["https://example.com/"]);
  });

  it("focuses the view only while the window is focused and the view is shown", async () => {
    const w = world();
    await w.tabs.open("t1", "example.com");
    const wc = w.made[0].webContents;
    w.tabs.act("t1", "focus");
    assert.equal(wc.focused, false);
    w.tabs.place("t1", RECT);
    w.win.focusedWindow = false;
    w.tabs.act("t1", "focus");
    assert.equal(wc.focused, false);
    w.win.focusedWindow = true;
    w.tabs.act("t1", "focus");
    assert.equal(wc.focused, true);
  });

  it("closes a tab's webContents; closing the last leaves no view (WM4)", async () => {
    const w = world();
    await w.tabs.open("t1", "example.com");
    w.tabs.close("nobody");
    w.tabs.close("t1");
    assert.equal(w.made[0].webContents.closed, true);
    assert.deepEqual(w.win.children, []);
    w.tabs.act("t1", "reload");
    assert.equal(w.made[0].webContents.reloads, 0);
  });

  it(`keeps at most ${MAX_LIVE} live views; the least recently shown goes first (WM2)`, async () => {
    const w = world();
    for (const id of ["a", "b", "c"]) {
      await w.tabs.open(id, `${id}.example`);
      w.tabs.place(id, RECT);
      await w.clock.advance(10);
    }
    w.tabs.place("a", RECT);
    await w.tabs.open("d", "d.example");
    assert.equal(MAX_LIVE, 3);
    assert.equal(w.made[1].webContents.closed, true);
    assert.equal(w.win.children.length, 3);
    assert.deepEqual(w.states().filter((s) => !s.live).map((s) => s.tabId), ["b"]);
    assert.deepEqual(await w.tabs.open("b", "b.example"), { ok: true, url: "https://b.example/" });
    assert.equal(w.made.length, 5);
  });

  it("closes a web tab's view hidden for fifteen minutes, never a shown one, and says it went idle (WM3, WR-1, WR-6, WR-8)", async () => {
    const w = world();
    await w.tabs.open("t1", "example.com");
    w.tabs.place("t1", RECT);
    await w.clock.advance(WEB_IDLE_MS * 2);
    assert.equal(w.made[0].webContents.closed, false);
    w.tabs.place("t1", null);
    await w.clock.advance(WEB_IDLE_MS - 1);
    assert.equal(w.made[0].webContents.closed, false);
    await w.clock.advance(1);
    assert.equal(w.made[0].webContents.closed, true);
    assert.deepEqual([w.states().at(-1).live, w.states().at(-1).retired], [false, { why: "idle", wasShown: false, n: 1 }]);
    assert.deepEqual([WEB_IDLE_MS, IDLE_MS], [900000, 300000]);
    // Open again: the reason is gone while the view lives, and the next close counts on.
    await w.tabs.open("t1", "example.com");
    assert.equal("retired" in w.states().at(-1), false);
    await w.clock.advance(WEB_IDLE_MS);
    assert.deepEqual(w.states().at(-1).retired, { why: "idle", wasShown: false, n: 2 });
  });

  it("a room-retire of a shown tab reports wasShown true, of a hidden one false; the tab's own close says nothing (WR-1)", async () => {
    const w = world();
    for (const id of ["a", "b", "c"]) {
      await w.tabs.open(id, `${id}.example`);
      w.tabs.place(id, RECT);
      await w.clock.advance(10);
    }
    await w.tabs.open("d", "d.example");
    assert.deepEqual(w.states().filter((s) => s.tabId === "a").at(-1).retired, { why: "room", wasShown: true, n: 1 });
    w.tabs.place("b", null);
    await w.tabs.open("a", "a.example");
    assert.deepEqual(w.states().filter((s) => s.tabId === "b").at(-1).retired, { why: "room", wasShown: false, n: 1 });
    const before = w.states().length;
    w.tabs.close("c");
    assert.equal(w.states().length, before, "a closed tab reports nothing");
  });

  it("hides every view when the app page navigates or dies, closes them with the window (BD13)", async () => {
    const w = world();
    await w.tabs.open("t1", "example.com");
    const view = w.made[0];
    w.tabs.place("t1", RECT);
    w.win.webContents.emit("did-start-navigation", { isMainFrame: true, isSameDocument: true });
    assert.equal(view.visible, true);
    w.win.webContents.emit("did-start-navigation", { isMainFrame: true, isSameDocument: false });
    assert.equal(view.visible, false);
    w.tabs.place("t1", RECT);
    w.win.webContents.emit("render-process-gone", {}, { reason: "crashed" });
    assert.equal(view.visible, false);
    w.win.emit("closed");
    assert.equal(view.webContents.closed, true);
  });

  it("reports the full state shape and the app's chords to the main page", async () => {
    const w = world();
    await w.tabs.open("t1", "example.com");
    const wc = w.made[0].webContents;
    wc.title = "Example";
    wc.emit("page-title-updated", {}, "Example");
    assert.deepEqual(w.states().at(-1), { tabId: "t1", url: "https://example.com/", title: "Example", canGoBack: true, canGoForward: false, loading: false, live: true, problem: null });
    wc.emit("before-input-event", fakeEvent(), { type: "keyDown", code: "KeyW", control: true, meta: false, alt: false, shift: false });
    assert.deepEqual(w.win.webContents.sent.at(-1), { channel: "browser:chord", payload: { tabId: "t1", chord: "close-tab" } });
  });

  it("reports a refused download on the tab whose page asked (BD15)", async () => {
    const w = world();
    await w.tabs.open("t1", "example.com");
    w.ses.events["will-download"](fakeEvent(), {}, w.made[0].webContents);
    assert.deepEqual(w.states().at(-1).problem, { kind: "blocked", detail: "download" });
  });

  it("loads an allowed window.open in the same view (BD1)", async () => {
    const w = world();
    await w.tabs.open("t1", "example.com");
    const wc = w.made[0].webContents;
    assert.deepEqual(wc.openHandler({ url: "https://other.example/" }), { action: "deny" });
    assert.deepEqual(wc.loads, ["https://example.com/", "https://other.example/"]);
  });

  it("owns only its views' contents", async () => {
    const w = world();
    assert.equal(w.tabs.ownsContents(w.win.webContents), false);
    await w.tabs.open("t1", "example.com");
    assert.equal(w.tabs.ownsContents(w.made[0].webContents), true);
    assert.equal(w.tabs.ownsContents(w.win.webContents), false);
  });
});

describe("registerBrowserIpc", () => {
  function wired(allowed) {
    const handles = {};
    const ons = {};
    const calls = [];
    const ipcMain = { handle: (name, fn) => { handles[name] = fn; }, on: (name, fn) => { ons[name] = fn; } };
    const tabs = {
      open: async (...args) => { calls.push(["open", ...args]); return { ok: true, url: "https://example.com/" }; },
      search: async (...args) => { calls.push(["search", ...args]); return { ok: true, url: "https://s.example/?q=x" }; },
      place: (...args) => calls.push(["place", ...args]),
      act: (...args) => calls.push(["act", ...args]),
      close: (...args) => calls.push(["close", ...args]),
    };
    registerBrowserIpc(ipcMain, tabs, () => allowed);
    return { handles, ons, calls };
  }

  it("registers the contract's eight channels", () => {
    const { handles, ons } = wired(true);
    assert.deepEqual(Object.keys(handles), ["browser:open", "browser:open-link", "browser:search", "browser:preview", "browser:preview-refresh"]);
    assert.deepEqual(Object.keys(ons).sort(), ["browser:act", "browser:close", "browser:place"]);
  });

  it("forwards an allowed sender", async () => {
    const { handles, ons, calls } = wired(true);
    assert.deepEqual(await handles["browser:open"]({}, "t1", "example.com"), { ok: true, url: "https://example.com/" });
    assert.deepEqual(await handles["browser:search"]({}, "t1", "https://s.example/?q={query}", "x"), { ok: true, url: "https://s.example/?q=x" });
    ons["browser:place"]({}, "t1", RECT);
    ons["browser:act"]({}, "t1", "back");
    ons["browser:close"]({}, "t1");
    assert.deepEqual(calls, [["open", "t1", "example.com"], ["search", "t1", "https://s.example/?q={query}", "x"], ["place", "t1", RECT], ["act", "t1", "back"], ["close", "t1"]]);
  });

  it("refuses every channel to any other sender", async () => {
    const { handles, ons, calls } = wired(false);
    assert.deepEqual(await handles["browser:open"]({}, "t1", "example.com"), { ok: false, reason: "off" });
    assert.deepEqual(await handles["browser:search"]({}, "t1", "https://s.example/?q={query}", "x"), { ok: false, reason: "off" });
    ons["browser:place"]({}, "t1", RECT);
    ons["browser:act"]({}, "t1", "back");
    ons["browser:close"]({}, "t1");
    assert.deepEqual(calls, []);
  });
});

describe("webTabFor (BD6)", () => {
  it("is on in the hardened editions on this computer's own profile with the sandbox on", () => {
    assert.equal(webTabFor("full", { remote: false, noSandbox: false }), true);
    assert.equal(webTabFor("files", { remote: false, noSandbox: false }), true);
  });
  it("is off with a remote profile, under no-sandbox and in any other edition", () => {
    assert.equal(webTabFor("full", { remote: true, noSandbox: false }), false);
    assert.equal(webTabFor("files", { remote: false, noSandbox: true }), false);
    assert.equal(webTabFor("web", { remote: false, noSandbox: false }), false);
    assert.equal(webTabFor(undefined, { remote: false, noSandbox: false }), false);
  });
});
