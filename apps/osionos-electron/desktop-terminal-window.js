// The files edition's terminal (groot F14 ruling T2/T3, amended by ADR 0096): a top-level window on
// app://terminal with its own preload. Two things open it: a key the main process registered, and
// the app's Terminal menu or dock through one guarded channel (openFromAppHandler; main.js
// registers it). The app's page still holds no shell, and its window-open handler denies every
// app:// URL.
const path = require("node:path");

// WHY (ADR 0096 TO4): a hostile script in the app's page could put a command on the clipboard, wait
// for the owner to hold Ctrl or Cmd, and ask for the terminal, so the paste they had started lands
// in the shell. After an open the page asked for, the terminal drops every key for this long, counted
// again from the moment the window takes focus. The owner's own key does not start the wait.
// Caveat: only keys are held. A paste made later than this, a mouse paste, or a shell without
// bracketed paste (cmd.exe runs a pasted line at its first newline) is not stopped.
const KEY_HOLD_MS = 1000;

// electron is read when a window is first made, not when this file loads: the unit tests run
// where electron is not installed (run 48834936179 failed on that require).
function createTerminalWindow({ endShells, now = Date.now, Window = require("electron").BrowserWindow }) {
  let win = null;
  let keysHeldUntil = 0;
  let holdOnFocus = false;
  const show = () => {
    if (win) { win.focus(); return; }
    win = new Window({
      width: 960,
      height: 560,
      autoHideMenuBar: true,
      title: "Terminal",
      backgroundColor: "#1e1e1e",
      webPreferences: { preload: path.join(__dirname, "terminal-preload.js"), contextIsolation: true, nodeIntegration: false, sandbox: true },
    });
    const id = win.webContents.id;
    win.webContents.on("did-start-navigation", (details) => {
      if (details.isMainFrame && !details.isSameDocument) endShells(id);
    });
    win.webContents.on("render-process-gone", () => endShells(id));
    win.webContents.on("destroyed", () => endShells(id));
    win.webContents.on("before-input-event", (event) => {
      if (now() < keysHeldUntil) event.preventDefault();
    });
    win.on("focus", () => {
      if (!holdOnFocus) return;
      holdOnFocus = false;
      keysHeldUntil = now() + KEY_HOLD_MS;
    });
    win.on("closed", () => { win = null; });
    win.loadURL("app://terminal/index.html");
  };
  return {
    contents: () => (win && !win.isDestroyed() ? win.webContents : null),
    open: show,
    openFromApp() {
      keysHeldUntil = now() + KEY_HOLD_MS;
      holdOnFocus = true;
      show();
    },
  };
}

// The guard on the app's request to open the terminal (ADR 0096 TO2/TO3). allowed(event) is the
// C12 sender check: the main window's top frame on the app's own page. The request carries no
// argument and gets no reply. WHY the focus test: a page the owner is not looking at has no menu
// they could have clicked.
function openFromAppHandler({ allowed, mainWindow, terminal }) {
  return (event) => {
    const main = mainWindow();
    if (main && !main.isDestroyed() && allowed(event) && main.isFocused()) terminal.openFromApp();
  };
}

module.exports = { createTerminalWindow, openFromAppHandler, KEY_HOLD_MS };
