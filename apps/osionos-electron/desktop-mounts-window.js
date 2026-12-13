// "Attach a database" (groot ADR 0091 L17–L20): the owner's own engines, reached by the local
// router only. Credentials are typed here, sealed by the OS keychain (desktop-mounts.js) and
// handed to the router child alone; the app's window only ever sees id, name and engine.
const { BrowserWindow, ipcMain, safeStorage } = require("electron");
const crypto = require("node:crypto");
const path = require("node:path");
const { ENGINES } = require("./desktop-mounts");
const { sealedFiles } = require("./desktop-seal");

// Only the window's own top frame (a file: page) may call in.
function fromMountsWindow(event, win) {
  return Boolean(win) && event.sender === win.webContents && event.senderFrame === event.sender.mainFrame
    && String(event.senderFrame.url).startsWith("file:");
}

// databases: the attached-databases store (desktop-databases.js), shared with the app's /api/databases.
function createMountsWindow({ databases, whenReady = async () => {} }) {
  let win = null;
  // Set by the engine offer, read once by the window's first list (LE7): no new channel.
  let prefill = null;
  const validPrefill = (p) => (p && Object.hasOwn(ENGINES, p.engine) && ["127.0.0.1", "::1"].includes(p.host) && Number.isInteger(p.port) && p.port > 0 && p.port < 65536
    ? { engine: p.engine, host: p.host, port: p.port } : null);
  const guarded = (fn) => async (event, ...args) => {
    if (!fromMountsWindow(event, win)) throw new Error("not the databases window");
    await whenReady();
    return fn(...args);
  };
  const takePrefill = () => { const fill = prefill; prefill = null; return fill ? { prefill: fill } : {}; };
  ipcMain.handle("mounts:list", guarded(async () => {
    const head = { ...takePrefill(), engines: Object.keys(ENGINES) };
    try {
      return { ...head, mounts: databases.list(), sealed: sealedFiles(safeStorage).sealed };
    } catch (e) {
      if (e?.code !== "KEYCHAIN_LOCKED") throw e;
      return { ...head, mounts: [], sealed: true, locked: true, message: e.message };
    }
  }));
  ipcMain.handle("mounts:attach", guarded((input) => databases.attach({ ...input, id: crypto.randomUUID() })));
  ipcMain.handle("mounts:detach", guarded((id) => databases.detach(id)));
  return {
    // An open window is only focused: what the owner already typed is never overwritten (LE9).
    open(fill) {
      if (win) { win.focus(); return; }
      prefill = validPrefill(fill);
      win = new BrowserWindow({
        width: 520, height: 640, minimizable: false, maximizable: false, autoHideMenuBar: true, title: "Attached databases",
        webPreferences: { partition: "mounts-window", preload: path.join(__dirname, "mounts-preload.js"), contextIsolation: true, nodeIntegration: false, sandbox: true },
      });
      win.on("closed", () => { win = null; });
      win.loadFile(path.join(__dirname, "mounts.html"));
    },
  };
}

module.exports = { createMountsWindow };
