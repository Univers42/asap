// The files edition's terminal (ADR 0097): a view on app://terminal, with its own preload, laid
// over the main window's panel. The app's page holds no shell; through three guarded channels it
// can only say where the panel is (or that it is hidden), ask for the view to be shown, and give
// it the app's code theme. main.js registers those channels, the view's clipboard read and its
// menu, so this file listens to no IPC; it sends the view terminal:open, carrying a cwd ticket
// (ADR 0109 WB13), and terminal:theme.
const path = require("node:path");
const { senderAllowed } = require("./desktop-guards");
const { viewBounds } = require("./desktop-view-bounds");
const { OPAQUE_BACKGROUND } = require("./desktop-window-glass");

// WHY (ADR 0097 TP7, from ADR 0096 TO4): a hostile script in the app's page could put a command on
// the clipboard, wait for the owner to hold Ctrl or Cmd, and show or move the terminal under the
// pointer, so the paste they had started lands in the shell. After anything the page drove, the
// view drops every key for this long. The owner's own Ctrl+` does not start the wait.
// Caveat: only keys are held. A paste retried after the second, a mouse or middle-click (PRIMARY)
// paste, or a shell without bracketed paste (cmd.exe runs a pasted line at its first newline) is
// not stopped.
const KEY_HOLD_MS = 1000;

// Caveat: below this the shell is unusable, so a panel squeezed smaller hides the view instead.
const MIN_SIZE = { width: 120, height: 60 };

// Caveat: an open the view's page could not hear within 30 s (a slow first load) is dropped, so
// that click opens nothing; the owner clicks again.
const OPEN_WAIT_MS = 30_000;

// #249: the Run box hands focus back to the window a moment after it closes, and at load 25 one task
// in eight asked before it came, so TO3 refused it. A start after the box waits this long for it.
// Caveat: a focus slower than this still refuses the task ("could not start"); the owner runs it again.
const FOCUS_BACK_MS = 2000;

const toViewBounds = (rect, zoom, content) => viewBounds(rect, zoom, content, MIN_SIZE);

// The owner's chord between the page and the shell; the renderer binds the same key to the dock.
const isChord = (input) => input.type === "keyDown" && input.control && !input.meta && !input.alt && !input.shift && input.code === "Backquote";

// WHY (devil T-THEME-5, 2026-12-14): main reads only what it paints, an opaque background, so the
// see-through window (G2-22) never shows through the view; the view's page checks every field.
// A hostile script in the app's page could paint the text the colour of the background to hide a
// shell's output; accepted, since it can already place and show the view.
const MAX_THEME_JSON = 16 * 1024;
function themeBackground(theme) {
  if (!theme || typeof theme !== "object" || Array.isArray(theme)) return null;
  let json;
  try { json = JSON.stringify(theme); } catch { return null; }
  if (json.length > MAX_THEME_JSON) return null;
  const bg = theme.colors && theme.colors.bg;
  return typeof bg === "string" && /^#[0-9a-f]{6}$/i.test(bg) ? bg : null;
}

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
  let theme = null;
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
    wc.on("did-finish-load", () => { loaded = true; sendTheme(); flushOpen(); });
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
    // WHY (G2-22): over a see-through main window, a view without its own colour shows the desktop.
    view.setBackgroundColor(theme ? theme.bg : OPAQUE_BACKGROUND);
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

  // Every load is a new page that has no theme yet, so the last one goes again (T-THEME-6).
  function sendTheme() {
    if (!theme || !view || !loaded || view.webContents.isDestroyed()) return;
    view.setBackgroundColor(theme.bg);
    view.webContents.send("terminal:theme", theme.value);
  }

  function setTheme(value) {
    const bg = themeBackground(value);
    if (!bg) return;
    theme = { value, bg };
    sendTheme();
  }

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

  // Settles once the main window has focus, or after FOCUS_BACK_MS; open() still checks it (TO3).
  function focusBack() {
    const win = mainWindow();
    if (!live(win) || win.isFocused()) return Promise.resolve();
    return new Promise((resolve) => {
      const done = () => { clearTimeout(timer); win.removeListener("focus", done); resolve(); };
      const timer = setTimeout(done, FOCUS_BACK_MS);
      win.once("focus", done);
    });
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

  // The view's right-click (terminalMenu.mjs) pops in main so it is not clipped to the view. Only the
  // shown view's own top frame asks; the popup checks the fields against main's own label table.
  let menus = null;
  function popMenu(event, fields, makePop) {
    const wc = view && !view.webContents.isDestroyed() ? view.webContents : null;
    if (!wc || !visible || !senderAllowed(event, wc, "terminal")) return Promise.resolve({ error: "Unsupported" });
    menus ??= makePop();
    return menus.then((pop) => pop(fields));
  }

  return {
    open,
    focusBack,
    readClipboard,
    popMenu,
    contents: () => (view && !view.webContents.isDestroyed() ? view.webContents : null),
    // allowed(event) is the C12 sender check: the main window's top frame on the app's own page.
    placeFromApp: (event, rect) => { if (allowed(event)) place(rect); },
    showFromApp: (event) => { if (allowed(event)) show(); },
    themeFromApp: (event, value) => { if (allowed(event)) setTheme(value); },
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

module.exports = { createTerminalView, toViewBounds, KEY_HOLD_MS, FOCUS_BACK_MS };
