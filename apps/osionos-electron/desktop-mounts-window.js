// "Attach a database" (groot ADR 0091 L17–L20): the owner's own engines, reached by the local
// router only. Credentials are typed here, sealed by the OS keychain (desktop-mounts.js) and
// handed to the router child alone; the renderer and the bridge only ever see id, name, engine.
// An attach is kept only when the router can introspect the database; otherwise it is undone.
const { BrowserWindow, ipcMain, safeStorage } = require("electron");
const crypto = require("node:crypto");
const path = require("node:path");
const { ENGINES, validMount, loadMounts, saveMounts } = require("./desktop-mounts");

// Only the window's own top frame (a file: page) may call in.
function fromMountsWindow(event, win) {
  return Boolean(win) && event.sender === win.webContents && event.senderFrame === event.sender.mainFrame
    && String(event.senderFrame.url).startsWith("file:");
}

const listed = (m) => ({ id: m.id, label: m.label, engine: m.engine });

// file: where mounts are kept. handle(): the running native suite (setMounts, probeMount,
// ports) or null; its own loopback ports are never a mount target.
function createMountsWindow({ file, handle }) {
  let win = null;
  // One change at a time: each restarts the router and rewrites the file.
  let last = Promise.resolve();
  const guarded = (fn) => (event, ...args) => {
    if (!fromMountsWindow(event, win)) return Promise.reject(new Error("not the databases window"));
    const run = last.then(() => fn(...args));
    last = run.catch(() => {});
    return run;
  };
  const suite = () => {
    const h = handle();
    if (!h) throw new Error("ASAP's local backend is not running.");
    return h;
  };
  ipcMain.handle("mounts:list", guarded(() => ({
    engines: Object.keys(ENGINES), mounts: loadMounts(file, safeStorage).map(listed),
    sealed: Boolean(safeStorage.isEncryptionAvailable()) && safeStorage.getSelectedStorageBackend?.() !== "basic_text",
  })));
  ipcMain.handle("mounts:attach", guarded(async (input) => {
    const current = loadMounts(file, safeStorage);
    const mount = validMount({ ...input, id: crypto.randomUUID() }, Object.values(suite().ports));
    await suite().setMounts([...current, mount]);
    const probe = await suite().probeMount(mount.id);
    if (!probe.ok) {
      await suite().setMounts(current);
      throw new Error(`ASAP could not open this database: ${probe.message}`);
    }
    const sealed = saveMounts(file, [...current, mount], safeStorage);
    return { mount: listed(mount), tables: probe.tables, sealed };
  }));
  ipcMain.handle("mounts:detach", guarded(async (id) => {
    const next = loadMounts(file, safeStorage).filter((m) => m.id !== String(id));
    await suite().setMounts(next);
    saveMounts(file, next, safeStorage);
  }));
  return {
    load: () => loadMounts(file, safeStorage),
    open() {
      if (win) { win.focus(); return; }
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
