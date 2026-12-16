"use strict";
// Fake electron objects for the files edition's terminal view (ADR 0097): a recording webContents,
// a main window and a view class, wired to createTerminalView with a clock the test drives.
const { senderAllowed } = require("../../desktop-guards");
const { createTerminalView } = require("../../desktop-terminal-view");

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
    once: (name, fn) => { winListeners[name] = fn; },
    removeListener: (name, fn) => { if (winListeners[name] === fn) delete winListeners[name]; },
    listens: (name) => Boolean(winListeners[name]),
    emit: (name) => winListeners[name](),
  };
  const ended = [];
  const clock = { t: 0 };
  let current = win;
  const terminal = createTerminalView({ endShells: (id) => ended.push(id), mainWindow: () => current, allowed: (e) => senderAllowed(e, current && current.webContents), now: () => clock.t, View });
  terminal.attach(win);
  return { terminal, win, app, views, ended, clock, view: () => views[0], drop: () => { current = null; } };
}

module.exports = { contents, event, fakeContents, key, CHORD, keyIsDropped, setup };
