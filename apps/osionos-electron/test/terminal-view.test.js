"use strict";
// The files edition's terminal view (ADR 0097) against fake electron objects: where the page may
// place it, when it takes focus, when it drops keys, and when its shells end.
const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { toViewBounds, KEY_HOLD_MS, FOCUS_BACK_MS } = require("../desktop-terminal-view");
const { contents, event, key, CHORD, keyIsDropped, setup } = require("./support/terminal-view-fakes");
const { OPAQUE_BACKGROUND } = require("../desktop-window-glass");

const root = path.join(__dirname, "..");
const source = (file) => fs.readFileSync(path.join(root, file), "utf8");
const RECT = { x: 0, y: 500, width: 1280, height: 300 };

describe("the files edition's terminal view", () => {
  it("G2-22: the view paints its own opaque background, so a see-through main window does not show through it", () => {
    const s = setup();
    s.terminal.placeFromApp(event(s.app), RECT);
    assert.equal(s.view().background, OPAQUE_BACKGROUND);
    assert.match(s.view().background, /^#[0-9a-f]{6}$/i, "six hex digits: no alpha channel");
  });

  // The owner's Mac terminal stayed black on every theme (2026-12-14): nothing sent the view one.
  const THEME = { kind: "light", colors: { bg: "#fafaf9", fg: "#1c1917" } };
  it("T-THEME-5/6: the app's theme paints the view once its page loads, and again after each reload", () => {
    const s = setup();
    s.terminal.themeFromApp(event(s.app), THEME);
    s.terminal.placeFromApp(event(s.app), RECT);
    const v = s.view();
    assert.equal(v.background, "#fafaf9", "a view built after the theme starts in it");
    assert.deepEqual(v.webContents.sends, [], "the page cannot hear it before it loads");
    v.webContents.emit("did-finish-load");
    assert.deepEqual(v.webContents.sends, [["terminal:theme", THEME]]);
    const dark = { kind: "dark", colors: { bg: "#111317" } };
    s.terminal.themeFromApp(event(s.app), dark);
    assert.equal(v.background, "#111317");
    v.webContents.emit("did-finish-load");
    assert.deepEqual(v.webContents.sends.map((m) => m[1]), [THEME, dark, dark]);
  });

  it("T-THEME-5: a theme from anyone but the app's top frame, or one main cannot paint opaque, changes nothing", () => {
    const bad = [null, "#fff", [], { colors: {} }, { colors: { bg: "#ffffff80" } }, { colors: { bg: "red" } }, { colors: { bg: "#ffffff" }, pad: "x".repeat(17 * 1024) }];
    const s = setup();
    s.terminal.placeFromApp(event(s.app), RECT);
    s.view().webContents.emit("did-finish-load");
    for (const value of bad) s.terminal.themeFromApp(event(s.app), value);
    s.terminal.themeFromApp(event(s.app, { url: "app://osionos/index.html" }), THEME);
    s.terminal.themeFromApp(event(contents(8, "app://terminal/index.html")), THEME);
    assert.deepEqual(s.view().webContents.sends, []);
    assert.equal(s.view().background, OPAQUE_BACKGROUND);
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
    assert.deepEqual(main.match(/ipcMain\.(?:on|handle)\("terminal[^"]*"/g), ['ipcMain.on("terminal:place"', 'ipcMain.on("terminal:show"', 'ipcMain.on("terminal:theme"', 'ipcMain.handle("terminal:clipboard-read"', 'ipcMain.handle("terminal:menu"']);
    assert.doesNotMatch(source("desktop-terminal-view.js"), /ipcMain/);
    assert.doesNotMatch(source("terminal-preload.js"), /invoke\("(?!pty:create"|terminal:clipboard-read"\)|terminal:menu", fields\))/);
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

  it("#249: focusBack settles at once when focused, on the focus event, or after FOCUS_BACK_MS, and leaves no listener", async (t) => {
    await setup().terminal.focusBack();
    const late = setup({ focused: false });
    let settled = false;
    const waiting = late.terminal.focusBack().then(() => { settled = true; });
    await Promise.resolve();
    assert.equal(settled, false, "waits while the Run box still has focus");
    late.win.focused = true;
    late.win.emit("focus");
    await waiting;
    assert.equal(late.win.listens("focus"), false);
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const never = setup({ focused: false });
    const gaveUp = never.terminal.focusBack();
    t.mock.timers.tick(FOCUS_BACK_MS);
    await gaveUp;
    assert.equal(never.win.listens("focus"), false);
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
