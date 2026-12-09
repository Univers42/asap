// The files edition's terminal (groot F14 ruling T2/T3): a top-level window on app://terminal
// with its own preload. Only a key the main process registered opens it; the app's page has no
// IPC that does, and its window-open handler denies every app:// URL.
const { BrowserWindow } = require("electron");
const path = require("node:path");

// endShells(contentsId): a reload, crash or close of this window kills the shells it owned (C6).
function createTerminalWindow({ endShells }) {
  let win = null;
  return {
    // The broker accepts create and kill from this webContents alone (T4).
    contents: () => (win && !win.isDestroyed() ? win.webContents : null),
    open() {
      if (win) { win.focus(); return; }
      win = new BrowserWindow({
        width: 960, height: 560, autoHideMenuBar: true, title: "Terminal", backgroundColor: "#1e1e1e",
        webPreferences: { preload: path.join(__dirname, "terminal-preload.js"), contextIsolation: true, nodeIntegration: false, sandbox: true },
      });
      const id = win.webContents.id;
      win.webContents.on("did-start-navigation", (d) => { if (d.isMainFrame && !d.isSameDocument) endShells(id); });
      win.webContents.on("render-process-gone", () => endShells(id));
      win.webContents.on("destroyed", () => endShells(id));
      win.on("closed", () => { win = null; });
      win.loadURL("app://terminal/index.html");
    },
  };
}

module.exports = { createTerminalWindow };
