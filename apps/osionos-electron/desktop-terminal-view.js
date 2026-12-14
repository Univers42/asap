// The files edition's terminal (ADR 0097): a view on app://terminal, with its own preload, laid
// over the main window's panel. The app's page holds no shell; through two guarded channels it can
// only say where the panel is (or that it is hidden) and ask for the view to be shown. main.js
// registers those channels and the view's clipboard read, so this file listens to no IPC; it sends
// the view one message, terminal:open, carrying a cwd ticket (ADR 0109 WB13).
const path = require("node:path");
const { senderAllowed } = require("./desktop-guards");

// WHY (ADR 0097 TP7, from ADR 0096 TO4): a hostile script in the app's page could put a command on
// the clipboard, wait for the owner to hold Ctrl or Cmd, and show or move the terminal under the
// pointer, so the paste they had started lands in the shell. After anything the page drove, the
// view drops every key for this long. The owner's own Ctrl+` does not start the wait.
// Caveat: only keys are held. A paste retried after the second, a mouse or middle-click (PRIMARY)
// paste, or a shell without bracketed paste (cmd.exe runs a pasted line at its first newline) is
// not stopped.
const KEY_HOLD_MS = 1000;

// Caveat: below this the shell is unusable, so a panel squeezed smaller hides the view instead.
const MIN_WIDTH = 120;
const MIN_HEIGHT = 60;

// Caveat: an open the view's page could not hear within 30 s (a slow first load) is dropped, so
// that click opens nothing; the owner clicks again.
const OPEN_WAIT_MS = 30_000;

const isFiniteNumber = (n) => typeof n === "number" && Number.isFinite(n);

// The page's rect is CSS pixels relative to the content area; the view wants integer DIP. Edges are
// rounded, not sizes, so the view meets the panel's edges without a gap. Anything malformed, off
// the window or too small is a hide (null).
function toViewBounds(rect, zoom, content) {
  if (!rect || typeof rect !== "object" || Array.isArray(rect)) return null;
  const { x, y, width, height } = rect;
  if (![x, y, width, height, zoom].every(isFiniteNumber)) return null;
  if (x < 0 || y < 0 || width <= 0 || height <= 0 || zoom <= 0) return null;
  const x0 = Math.round(x * zoom);
  const y0 = Math.round(y * zoom);
  const x1 = Math.min(Math.round((x + width) * zoom), content.width);
  const y1 = Math.min(Math.round((y + height) * zoom), content.height);
  if (x1 - x0 < MIN_WIDTH || y1 - y0 < MIN_HEIGHT) return null;
  return { x: x0, y: y0, width: x1 - x0, height: y1 - y0 };
}

// The owner's chord between the page and the shell; the renderer binds the same key to the dock.
const isChord = (input) => input.type === "keyDown" && input.control && !input.meta && !input.alt && !input.shift && input.code === "Backquote";

const sameBounds = (a, b) => a && b && a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height;

// electron is read when the view is first made, not when this file loads: the unit tests run where
// electron is not installed (run 48834936179 failed on that require).
function createTerminalView({ endShells, mainWindow, allowed, now = Date.now, View = null }) {
  let view = null;
  let visible = false;
  let bounds = null;
  let heldUntil = 0;
  let loaded = false;
  let waiting = null;
  const hold = () => { heldUntil = now() + KEY_HOLD_MS; };
  const live = (win) => win && !win.isDestroyed();

  const build = (win) => {
    const Ctor = View || require("electron").WebContentsView;
    view = new Ctor({ webPreferences: { preload: path.join(__dirname, "terminal-preload.js"), contextIsolation: true, nodeIntegration: false, sandbox: true } });
    const wc = view.webContents;
    const id = wc.id;
    // The app-wide guards would let this view open or load app://osionos; it may do neither.
    wc.setWindowOpenHandler(() => ({ action: "deny" }));
    wc.on("will-navigate", (event) => event.preventDefault());
    wc.on("will-frame-navigate", (event) => { if (event.isMainFrame) event.preventDefault(); });
    wc.on("did-start-navigation", (details) => {
      if (details.isMainFrame && !details.isSameDocument) { loaded = false; endShells(id); }
    });
    wc.on("did-finish-load", () => { loaded = true; flushOpen(); });
    wc.on("render-process-gone", () => endShells(id));
    wc.on("destroyed", () => endShells(id));
    wc.on("before-input-event", (event, input) => {
      if (isChord(input)) { event.preventDefault(); win.webContents.focus(); return; }
      if (now() < heldUntil) event.preventDefault();
    });
    // WHY (spike U1c): a hidden view whose page calls focus() takes the keyboard anyway.
    wc.on("focus", () => {
      if (!visible && win.webContents && !win.webContents.isDestroyed()) win.webContents.focus();
    });
    view.setVisible(false);
    win.contentView.addChildView(view);
    wc.loadURL("app://terminal/index.html");
  };

  const hide = () => {
    visible = false;
    if (!view) return;
    view.setVisible(false);
    const win = mainWindow();
    if (live(win) && view.webContents.isFocused()) win.webContents.focus();
  };

  const place = (rect) => {
    const win = mainWindow();
    if (!live(win)) return;
    const next = toViewBounds(rect, win.webContents.getZoomFactor(), win.getContentBounds());
    if (!next) { hide(); return; }
    if (!view) build(win);
    if (!visible || !sameBounds(bounds, next)) hold();
    bounds = next;
    view.setBounds(next);
    view.setVisible(true);
    visible = true;
  };

  // WHY the focus test: a page the owner is not looking at has no tab they could have clicked.
  const show = () => {
    const win = mainWindow();
    if (!live(win) || !win.isFocused() || !view || !visible) return;
    hold();
    view.webContents.focus();
  };

  // The ticket is minted for this view only once its page can hear it (ADR 0109 WB13).
  function flushOpen() {
    const request = waiting;
    if (!request || !view || !loaded) return;
    waiting = null;
    if (now() - request.at > OPEN_WAIT_MS) return;
    view.webContents.send("terminal:open", { ticket: request.mint(view.webContents.id) });
    show();
  }

  // TO3: a window the owner is not looking at gets no terminal, and nothing is minted for it.
  function open(mint) {
    const win = mainWindow();
    if (!live(win) || !win.isFocused()) return false;
    waiting = { mint, at: now() };
    flushOpen();
    return true;
  }

  // VS Code's terminal menu Paste (ADR 0109 WB3) reads through main, never the page's own
  // navigator.clipboard, so it is held with the keys (TP7): a page that moved the view under the
  // owner's pointer gets no paste from the menu item that landed there either. The guard is
  // decided when the page asks; Electron 44's clipboard.readText() answers a Promise.
  async function readClipboard(event, read) {
    const wc = view && !view.webContents.isDestroyed() ? view.webContents : null;
    if (!wc || !visible || now() < heldUntil || !senderAllowed(event, wc, "terminal")) return "";
    const text = await read();
    return typeof text === "string" ? text : "";
  }

  return {
    open,
    readClipboard,
    contents: () => (view && !view.webContents.isDestroyed() ? view.webContents : null),
    // allowed(event) is the C12 sender check: the main window's top frame on the app's own page.
    placeFromApp: (event, rect) => { if (allowed(event)) place(rect); },
    showFromApp: (event) => { if (allowed(event)) show(); },
    attach(win) {
      win.webContents.on("before-input-event", (event, input) => {
        if (!view || !visible || !isChord(input)) return;
        event.preventDefault();
        view.webContents.focus();
      });
      // A reload of the app's page keeps the shells; the view waits for the new page to place it.
      win.webContents.on("did-start-navigation", (details) => { if (details.isMainFrame && !details.isSameDocument) hide(); });
      win.on("closed", () => {
        if (view && !view.webContents.isDestroyed()) view.webContents.close();
        view = null;
        loaded = false;
        waiting = null;
        visible = false;
        bounds = null;
      });
    },
  };
}

module.exports = { createTerminalView, toViewBounds, KEY_HOLD_MS };
