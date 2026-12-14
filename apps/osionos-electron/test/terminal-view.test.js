"use strict";
// The files edition's terminal view (ADR 0097) against fake electron objects: where the page may
// place it, when it takes focus, when it drops keys, and when its shells end.
const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { senderAllowed } = require("../desktop-guards");
const { createTerminalView, toViewBounds, KEY_HOLD_MS } = require("../desktop-terminal-view");
const { OPAQUE_BACKGROUND } = require("../desktop-window-glass");

const root = path.join(__dirname, "..");
const source = (file) => fs.readFileSync(path.join(root, file), "utf8");
const contents = (id, url) => {
  const c = { id, isDestroyed: () => false, sends: [], send: (...a) => c.sends.push(a), sent: [], postMessage(...a) { c.sent.push(a); } };
  c.mainFrame = { url };
  return c;
};
const event = (sender, frame = sender.mainFrame) => ({ sender, senderFrame: frame });

// A webContents that records its listeners and focus calls, so a test can send it a key or a navigation.
function fakeContents(id, url) {
  const c = contents(id, url);
  Object.assign(c, {
    listeners: {}, focusCalls: 0, focused: false, zoom: 1, loaded: [], closed: false,
    on: (name, fn) => { (c.listeners[name] ||= []).push(fn); },
    emit: (name, ...args) => { for (const fn of c.listeners[name] || []) fn(...args); },
    focus: () => { c.focusCalls++; c.focused = true; },
    isFocused: () => c.focused,
    getZoomFactor: () => c.zoom,
    loadURL: (u) => { c.loaded.push(u); },
    setWindowOpenHandler: (fn) => { c.openHandler = fn; },
    close: () => { c.closed = true; },
  });
  return c;
}
const key = (code = "KeyA", mods = {}) => ({ type: "keyDown", code, key: "a", control: false, meta: false, alt: false, shift: false, ...mods });
const CHORD = key("Backquote", { control: true, key: "`" });
const keyIsDropped = (wc, input = key()) => {
  let dropped = false;
  wc.emit("before-input-event", { preventDefault: () => { dropped = true; } }, input);
  return dropped;
};

function setup({ focused = true } = {}) {
  const views = [];
  class View {
    constructor(options) { this.options = options; this.visible = true; this.bounds = null; this.webContents = fakeContents(8, "app://terminal/index.html"); views.push(this); }
    setBounds(b) { this.bounds = b; }
    setVisible(v) { this.visible = v; }
    setBackgroundColor(c) { this.background = c; }
  }
  const app = fakeContents(1, "app://osionos/index.html");
  const winListeners = {};
  const win = {
    webContents: app, focused, destroyed: false, children: [],
    isFocused: () => win.focused, isDestroyed: () => win.destroyed,
    getContentBounds: () => ({ x: 400, y: 300, width: 1280, height: 800 }),
    contentView: { addChildView: (v) => win.children.push(v) },
    on: (name, fn) => { winListeners[name] = fn; },
    emit: (name) => winListeners[name](),
  };
  const ended = [];
  const clock = { t: 0 };
  let current = win;
  const terminal = createTerminalView({ endShells: (id) => ended.push(id), mainWindow: () => current, allowed: (e) => senderAllowed(e, current && current.webContents), now: () => clock.t, View });
  terminal.attach(win);
  return { terminal, win, app, views, ended, clock, view: () => views[0], drop: () => { current = null; } };
}
const RECT = { x: 0, y: 500, width: 1280, height: 300 };

describe("the files edition's terminal view", () => {
  it("G2-22: the view paints its own opaque background, so a see-through main window does not show through it", () => {
    const s = setup();
    s.terminal.placeFromApp(event(s.app), RECT);
    assert.equal(s.view().background, OPAQUE_BACKGROUND);
    assert.match(s.view().background, /^#[0-9a-f]{6}$/i, "six hex digits: no alpha channel");
  });

  it("TP2: a sandboxed WebContentsView with the terminal preload, on app://terminal only, opening nothing", () => {
    const s = setup();
    s.terminal.placeFromApp(event(s.app), RECT);
    const v = s.view();
    assert.deepEqual(v.options.webPreferences, { preload: path.join(root, "terminal-preload.js"), contextIsolation: true, nodeIntegration: false, sandbox: true });
    assert.deepEqual(v.webContents.loaded, ["app://terminal/index.html"]);
    assert.deepEqual(s.win.children, [v]);
    assert.deepEqual(v.webContents.openHandler({ url: "https://example.com" }), { action: "deny" });
    for (const name of ["will-navigate"]) {
      let refused = false;
      v.webContents.emit(name, { preventDefault: () => { refused = true; } }, "app://osionos/index.html");
      assert.equal(refused, true, name);
    }
    let refused = false;
    v.webContents.emit("will-frame-navigate", { isMainFrame: true, url: "app://osionos/index.html", preventDefault: () => { refused = true; } });
    assert.equal(refused, true, "will-frame-navigate on the main frame");
  });

  it("TP4: place and show answer the main window's top frame only, and reply nothing", () => {
    const cases = [
      ["a sub-frame", (s) => event(s.app, { url: "app://osionos/index.html" })],
      ["a child window", () => event(contents(3, "app://osionos/index.html"))],
      ["the view itself", () => event(contents(8, "app://terminal/index.html"))],
      ["a remote origin in the main window", (s) => { s.app.mainFrame = { url: "https://example.com/" }; return event(s.app); }],
      ["no main window", (s) => { s.drop(); return event(s.app); }],
    ];
    for (const [name, make] of cases) {
      const s = setup();
      assert.equal(s.terminal.placeFromApp(make(s), RECT), undefined);
      assert.equal(s.views.length, 0, name);
    }
    const s = setup();
    assert.equal(s.terminal.showFromApp.length, 1, "show reads the event only");
    assert.equal(s.terminal.placeFromApp({ ...event(s.app), reply: () => assert.fail("no reply") }, RECT), undefined);
    assert.deepEqual(s.view().bounds, { x: 0, y: 500, width: 1280, height: 300 });
    const main = source("main.js");
    assert.deepEqual(main.match(/ipcMain\.(?:on|handle)\("terminal[^"]*"/g), ['ipcMain.on("terminal:place"', 'ipcMain.on("terminal:show"']);
    assert.doesNotMatch(source("desktop-terminal-view.js"), /ipcMain/);
    assert.doesNotMatch(source("terminal-preload.js"), /invoke\("(?!pty:create)/);
  });

  it("TP5: bounds become integer DIP inside the content area, or a hide", () => {
    const content = { x: 400, y: 300, width: 1280, height: 800 };
    const table = [
      [{ x: 100, y: 80, width: 300, height: 200 }, 1.25, { x: 125, y: 100, width: 375, height: 250 }],
      [{ x: 0.4, y: 500.6, width: 640.2, height: 299.5 }, 1, { x: 0, y: 501, width: 641, height: 299 }],
      [{ x: 1000, y: 600, width: 900, height: 900 }, 1, { x: 1000, y: 600, width: 280, height: 200 }],
      [{ x: 0, y: 0, width: 119, height: 300 }, 1, null],
      [{ x: 0, y: 0, width: 300, height: 59 }, 1, null],
      [{ x: 1250, y: 0, width: 300, height: 300 }, 1, null],
      [{ x: 2000, y: 0, width: 300, height: 300 }, 1, null],
      [{ x: -1, y: 0, width: 300, height: 300 }, 1, null],
      [{ x: NaN, y: 0, width: 300, height: 300 }, 1, null],
      [{ x: 0, y: 0, width: Infinity, height: 300 }, 1, null],
      [{ x: "0", y: 0, width: 300, height: 300 }, 1, null],
      [null, 1, null], ["0,0,300,300", 1, null], [[0, 0, 300, 300], 1, null], [{ x: 0, y: 0 }, 1, null],
      [{ x: 0, y: 0, width: 300, height: 300 }, NaN, null],
    ];
    for (const [rect, zoom, want] of table) assert.deepEqual(toViewBounds(rect, zoom, content), want, JSON.stringify(rect));
  });

  it("TP5: a rect that becomes a hide hides the view", () => {
    const s = setup();
    s.terminal.placeFromApp(event(s.app), RECT);
    s.terminal.placeFromApp(event(s.app), { x: NaN });
    assert.equal(s.view().visible, false);
    s.terminal.placeFromApp(event(s.app), null);
    assert.equal(s.view().visible, false);
  });

  it("TP6c: show focuses the view only while the main window has focus and the view is placed", () => {
    const s = setup({ focused: false });
    s.terminal.placeFromApp(event(s.app), RECT);
    s.terminal.showFromApp(event(s.app));
    assert.equal(s.view().webContents.focusCalls, 0, "the main window has no focus");
    s.win.focused = true;
    s.terminal.placeFromApp(event(s.app), null);
    s.terminal.showFromApp(event(s.app));
    assert.equal(s.view().webContents.focusCalls, 0, "the view is hidden");
    s.terminal.placeFromApp(event(s.app), RECT);
    s.terminal.showFromApp(event(s.app, { url: "app://osionos/index.html" }));
    assert.equal(s.view().webContents.focusCalls, 0, "a sub-frame");
    s.terminal.showFromApp(event(s.app));
    assert.equal(s.view().webContents.focusCalls, 1);
  });

  it("TP6b: Ctrl+` in the main window focuses the shown view; in the view it hands focus back", () => {
    const s = setup();
    assert.equal(keyIsDropped(s.app, CHORD), false, "no view yet: the page's own Ctrl+` opens the dock");
    s.terminal.placeFromApp(event(s.app), RECT);
    assert.equal(keyIsDropped(s.app, key()), false, "other keys are the page's");
    assert.equal(keyIsDropped(s.app, CHORD), true);
    assert.equal(s.view().webContents.focusCalls, 1);
    assert.equal(keyIsDropped(s.view().webContents, CHORD), true);
    assert.equal(s.app.focusCalls, 1);
  });

  it("TP6: focus calls in the view module are exactly the three paths plus the two hand-backs", () => {
    const lines = source("desktop-terminal-view.js").split(/\r?\n/).filter((l) => /\.focus\(/.test(l) && !l.trim().startsWith("//"));
    assert.deepEqual(lines.map((l) => l.trim()), [
      "if (isChord(input)) { event.preventDefault(); win.webContents.focus(); return; }",
      "if (!visible && win.webContents && !win.webContents.isDestroyed()) win.webContents.focus();",
      "if (live(win) && view.webContents.isFocused()) win.webContents.focus();",
      "view.webContents.focus();",
      "view.webContents.focus();",
    ]);
  });

  it("U1c: a hidden view that takes focus by itself hands it back to the app's page", () => {
    const s = setup();
    s.terminal.placeFromApp(event(s.app), RECT);
    s.terminal.placeFromApp(event(s.app), null);
    s.view().webContents.emit("focus");
    assert.equal(s.app.focusCalls, 1);
    s.terminal.placeFromApp(event(s.app), RECT);
    s.view().webContents.emit("focus");
    assert.equal(s.app.focusCalls, 1, "a shown view keeps a focus a native click gave it");
  });

  it("TP7: keys are dropped for a second after anything the page drove", () => {
    const s = setup();
    s.terminal.placeFromApp(event(s.app), RECT);
    const wc = s.view().webContents;
    s.clock.t = 5000;
    s.terminal.showFromApp(event(s.app));
    s.clock.t = 5100;
    assert.equal(keyIsDropped(wc), true, "show at +0, key at +100");
    s.clock.t = 5000 + KEY_HOLD_MS + 100;
    assert.equal(keyIsDropped(wc), false, "key at +1100");
    s.clock.t = 9000;
    s.terminal.placeFromApp(event(s.app), { ...RECT, y: 400, height: 400 });
    s.clock.t = 9500;
    wc.emit("focus");
    assert.equal(keyIsDropped(wc), true, "place-move at +0, native click and key at +500");
    s.clock.t = 20000;
    assert.equal(keyIsDropped(s.app, CHORD), true);
    assert.equal(keyIsDropped(wc), false, "chord at +0, key at +0");
    s.clock.t = 30000;
    s.terminal.placeFromApp(event(s.app), { ...RECT, y: 400, height: 400 });
    assert.equal(keyIsDropped(wc), false, "the same rect again moves nothing");
    assert.equal(KEY_HOLD_MS >= 1000, true);
  });

  it("TP7: the first place, which creates and shows the view, holds keys too", () => {
    const s = setup();
    s.clock.t = 100;
    s.terminal.placeFromApp(event(s.app), RECT);
    s.clock.t = 600;
    assert.equal(keyIsDropped(s.view().webContents), true);
  });

  it("TP8: the page sends no colours: place reads only the four numbers", () => {
    const s = setup();
    s.terminal.placeFromApp(event(s.app), { ...RECT, colors: { background: "red;}body{x" }, url: "https://example.com" });
    assert.deepEqual(s.view().bounds, { x: 0, y: 500, width: 1280, height: 300 });
    assert.deepEqual(s.view().webContents.loaded, ["app://terminal/index.html"]);
  });

  it("TP9: shells end with the view's page, not with a reload of the app's page", () => {
    const s = setup();
    s.terminal.placeFromApp(event(s.app), RECT);
    const wc = s.view().webContents;
    s.app.emit("did-start-navigation", { isMainFrame: true, isSameDocument: false });
    assert.deepEqual(s.ended, [], "an app page reload keeps the shells");
    assert.equal(s.view().visible, false, "and hides the view until the page places it again");
    wc.emit("did-start-navigation", { isMainFrame: true, isSameDocument: true });
    assert.deepEqual(s.ended, []);
    wc.emit("did-start-navigation", { isMainFrame: true, isSameDocument: false });
    wc.emit("render-process-gone");
    wc.emit("destroyed");
    assert.deepEqual(s.ended, [8, 8, 8]);
    s.win.emit("closed");
    assert.equal(wc.closed, true, "closing the main window destroys the view");
    assert.equal(s.terminal.contents(), null);
  });

  it("WB13: open mints nothing while the main window has no focus", () => {
    const s = setup({ focused: false });
    let mints = 0;
    s.terminal.placeFromApp(event(s.app), RECT);
    s.view().webContents.emit("did-finish-load");
    assert.equal(s.terminal.open(() => { mints++; return "t"; }), false);
    assert.equal(mints, 0);
    assert.deepEqual(s.view().webContents.sends, []);
  });

  it("WB13: an open waits for the view's page, mints for that view, then shows it and holds keys (TP7)", () => {
    const s = setup();
    const minted = [];
    s.clock.t = 1000;
    assert.equal(s.terminal.open((viewId) => { minted.push(viewId); return "tk"; }), true);
    s.terminal.placeFromApp(event(s.app), RECT);
    const wc = s.view().webContents;
    assert.deepEqual(minted, [], "nothing is minted before the page can hear it");
    s.clock.t = 5000;
    wc.emit("did-finish-load");
    assert.deepEqual(minted, [8]);
    assert.deepEqual(wc.sends, [["terminal:open", { ticket: "tk" }]]);
    assert.equal(wc.focusCalls, 1, "through the existing show");
    s.clock.t = 5000 + KEY_HOLD_MS - 1;
    assert.equal(keyIsDropped(wc), true);
    assert.equal(s.terminal.open(() => "tk2"), true, "a loaded view gets the next open at once");
    assert.deepEqual(wc.sends.at(-1), ["terminal:open", { ticket: "tk2" }]);
  });

  it("WB13: an open the view never loaded for within 30 s is dropped", () => {
    const s = setup();
    let mints = 0;
    s.terminal.open(() => { mints++; return "t"; });
    s.terminal.placeFromApp(event(s.app), RECT);
    s.clock.t = 30_001;
    s.view().webContents.emit("did-finish-load");
    assert.equal(mints, 0);
  });

  // Caveat: a source check: it reads main.js and the module for the focus paths, so a focus moved

  // through a variable holding the view's webContents would pass it.
});
