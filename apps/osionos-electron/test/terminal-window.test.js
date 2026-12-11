"use strict";
// The files edition's terminal (groot F14 ruling T1-T5, ADR 0096): the shell belongs to one
// top-level window on app://terminal; the app's own window cannot drive it, and can only ask for it
// to open.
const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { terminalWindowFor, createPtyBroker } = require("../desktop-pty");
const { senderAllowed } = require("../desktop-guards");
const { terminalCsp } = require("../desktop-app-protocol");

const contents = (id, url) => {
  const c = { id, isDestroyed: () => false, send() {}, sent: [], postMessage(...a) { c.sent.push(a); } };
  c.mainFrame = { url };
  return c;
};
const event = (sender, frame = sender.mainFrame) => ({ sender, senderFrame: frame });

describe("the files edition's terminal window", () => {
  it("only FILES gets the window; FULL keeps its panel", () => {
    assert.equal(terminalWindowFor("files"), true);
    for (const e of ["full", "local", undefined]) assert.equal(terminalWindowFor(e), false, e);
  });

  it("T4: pty:create from the app's window is refused; only the terminal window's top frame gets a shell", () => {
    const app = contents(1, "app://osionos/index.html");
    const terminal = contents(2, "app://terminal/index.html");
    let started = 0;
    const broker = createPtyBroker({
      senderAllowed: (e, c) => senderAllowed(e, c, "terminal"),
      mainContents: () => terminal,
      startHost: () => { started++; return { post() {} }; },
      randomId: () => "p1",
      createChannel: () => ({ port1: "host", port2: "page" }),
    });
    assert.equal(broker.create(event(app), 80, 24), null);
    assert.equal(broker.create(event(terminal, { url: "app://terminal/index.html" }), 80, 24), null, "a subframe");
    const strayPage = contents(2, "app://osionos/index.html");
    assert.equal(broker.create(event(strayPage), 80, 24), null, "another contents, even on the app's page");
    assert.equal(started, 0);
    assert.equal(broker.create(event(terminal), 80, 24), "p1");
    assert.deepEqual(terminal.sent, [["pty:port", { id: "p1" }, ["page"]]]);
    assert.deepEqual(app.sent, []);
  });

  it("T5: top-level, nothing may frame the page and it fetches only its own static origin", () => {
    const directive = (policy, name) => policy.split(";").map((s) => s.trim()).find((s) => s.startsWith(name + " "));
    const policy = terminalCsp({ topLevel: true });
    assert.equal(directive(policy, "connect-src"), "connect-src 'self'");
    assert.equal(directive(policy, "frame-ancestors"), "frame-ancestors 'none'");
    assert.equal(directive(policy, "script-src"), "script-src 'self' 'wasm-unsafe-eval'");
  });

  // Caveat: a source check: it reads main.js for the places the window is opened, so an opener
  // spelled another way (a variable holding .open) would pass it.
  it("T3 as amended by TO1/TO7: exactly two openers, the main-process key and the guarded channel", () => {
    const root = path.join(__dirname, "..");
    const main = fs.readFileSync(path.join(root, "main.js"), "utf8").split(/\r?\n/);
    const openers = main.filter((l) => /terminalWindow\.open|terminal: terminalWindow/.test(l));
    assert.equal(openers.length, 2);
    assert.equal(openers.filter((l) => /globalShortcut\.register\("CommandOrControl\+Shift\+X", terminalWindow\.open\)/.test(l)).length, 1);
    const guarded = 'if (terminalWindow) ipcMain.on("terminal:open", openFromAppHandler({ allowed: (event) => senderAllowed(event, mainWindow && mainWindow.webContents), mainWindow: () => mainWindow, terminal: terminalWindow }));';
    assert.equal(openers.filter((l) => l === guarded).length, 1);
    assert.deepEqual(main.join("\n").match(/ipcMain\.(?:on|handle)\("terminal[^"]*"/g), ['ipcMain.on("terminal:open"']);
    assert.doesNotMatch(fs.readFileSync(path.join(root, "desktop-terminal-window.js"), "utf8"), /ipcMain/);
    assert.doesNotMatch(fs.readFileSync(path.join(root, "terminal-preload.js"), "utf8"), /invoke\("(?!pty:create)/);
  });

  it("TO5: only the files edition's page gets openTerminal, it sends no argument, and no shell API comes with it", () => {
    const preload = fs.readFileSync(path.join(__dirname, "..", "preload.js"), "utf8");
    const mentions = preload.split("\n").filter((l) => l.includes("terminal"));
    assert.deepEqual(mentions.map((l) => l.trim()).filter((l) => !l.startsWith("//")), ['...(filesEdition ? { onPagesChanged, openTerminal: () => ipcRenderer.send("terminal:open") } : {}),']);
  });

  it("T1: the app window's preload exposes pty only with --osionos-pty, which FILES never passes", () => {
    const main = fs.readFileSync(path.join(__dirname, "..", "main.js"), "utf8");
    assert.match(main, /\.\.\.\(PTY_ENABLED \? \["--osionos-pty"\] : \[\]\)/);
    assert.match(main, /const PTY_ENABLED = ptyEnabledFor\(EDITION\);/);
  });
});

describe("terminal:open from the app's page (ADR 0096)", () => {
  const { createTerminalWindow, openFromAppHandler, KEY_HOLD_MS } = require("../desktop-terminal-window");
  const app = contents(1, "app://osionos/index.html");
  const mainWindowOn = (webContents, focused = true) => ({ webContents, isDestroyed: () => false, isFocused: () => focused });
  const opensFor = (sent, mainWindow) => {
    let opened = 0;
    const handler = openFromAppHandler({
      allowed: (e) => senderAllowed(e, mainWindow && mainWindow.webContents),
      mainWindow: () => mainWindow,
      terminal: { openFromApp: () => { opened++; } },
    });
    assert.equal(handler.length, 1, "the handler reads the event only");
    assert.equal(handler({ ...sent, reply: () => assert.fail("no reply is sent") }), undefined);
    return opened;
  };

  it("TO2: the app's top frame opens it; nothing else does", () => {
    assert.equal(opensFor(event(app), mainWindowOn(app)), 1);
    assert.equal(opensFor(event(app, { url: "app://osionos/index.html" }), mainWindowOn(app)), 0, "a sub-frame");
    assert.equal(opensFor(event(contents(3, "app://osionos/index.html")), mainWindowOn(app)), 0, "a child window");
    assert.equal(opensFor(event(contents(2, "app://terminal/index.html")), mainWindowOn(app)), 0, "the terminal window");
    const remote = contents(1, "https://example.com/index.html");
    assert.equal(opensFor(event(remote), mainWindowOn(remote)), 0, "a remote origin in the main window");
    assert.equal(opensFor(event(app), null), 0, "no main window");
    assert.equal(opensFor(event(app), { ...mainWindowOn(app), isDestroyed: () => true }), 0, "a destroyed main window");
  });

  it("TO3: nothing opens while the app's window does not have focus", () => {
    assert.equal(opensFor(event(app), mainWindowOn(app, false)), 0);
  });

  // A window that records its listeners, so a test can send it a key or a focus.
  function fakeWindows() {
    const made = [];
    class Window {
      constructor() {
        this.listeners = {};
        this.focused = 0;
        this.webContents = { id: 7, listeners: {}, on: (name, fn) => { this.webContents.listeners[name] = fn; } };
        made.push(this);
      }
      on(name, fn) { this.listeners[name] = fn; }
      focus() { this.focused++; }
      isDestroyed() { return false; }
      loadURL() {}
      keyIsDropped() {
        let dropped = false;
        this.webContents.listeners["before-input-event"]({ preventDefault: () => { dropped = true; } });
        return dropped;
      }
    }
    return { Window, made };
  }

  it("TO4: after the page asked, keys are dropped for a second counted from the window's focus", () => {
    const { Window, made } = fakeWindows();
    let clock = 0;
    const terminal = createTerminalWindow({ endShells() {}, now: () => clock, Window });
    terminal.openFromApp();
    const [win] = made;
    assert.equal(win.keyIsDropped(), true, "before the window even has focus");
    clock = 300;
    win.listeners.focus();
    clock = 300 + 100;
    assert.equal(win.keyIsDropped(), true);
    clock = 300 + KEY_HOLD_MS - 1;
    assert.equal(win.keyIsDropped(), true);
    clock = 300 + KEY_HOLD_MS + 100;
    assert.equal(win.keyIsDropped(), false);
    win.listeners.focus();
    assert.equal(win.keyIsDropped(), false, "a later focus the page did not cause holds nothing");
    assert.equal(KEY_HOLD_MS >= 1000, true);
  });

  it("TO4: asking again focuses the open window and holds its keys again", () => {
    const { Window, made } = fakeWindows();
    let clock = 5000;
    const terminal = createTerminalWindow({ endShells() {}, now: () => clock, Window });
    terminal.open();
    terminal.openFromApp();
    assert.equal(made.length, 1);
    assert.equal(made[0].focused, 1);
    clock += 100;
    assert.equal(made[0].keyIsDropped(), true);
    terminal.open();
    assert.equal(made[0].keyIsDropped(), true, "the key does not lift a wait the page started");
  });

  it("TO4: the owner's own key starts no wait", () => {
    const { Window, made } = fakeWindows();
    const terminal = createTerminalWindow({ endShells() {}, now: () => 0, Window });
    terminal.open();
    made[0].listeners.focus();
    assert.equal(made[0].keyIsDropped(), false);
  });
});
