"use strict";
// The browsing history's channels (ADR 0114 LS14, LS15). The web tab's views record through the
// recorder this returns; the app reads one snapshot per launcher open and hears each visit after.
// Every channel answers only the app's top frame (C12), and the preload exposes them only where
// the web tab is on, so a remote profile has no history at all.

const { createBrowsingHistory } = require("./desktop-browsing-history");

function startBrowsingHistory({ ipcMain, allowed, mainWindow, app, historyDir, profile, now, timers }) {
  const store = createBrowsingHistory({ dir: historyDir, profile, now, timers });

  const send = (entry) => {
    const w = mainWindow();
    if (entry && w && !w.isDestroyed()) w.webContents.send("history:visit", entry);
  };

  ipcMain.handle("history:snapshot", (event) => (allowed(event) ? store.snapshot() : []));
  ipcMain.handle("history:clear", async (event) => { if (allowed(event)) await store.clear(); });
  ipcMain.handle("history:forget", async (event, id) => { if (allowed(event)) await store.forget(id); });
  ipcMain.handle("history:user", (event, id) => {
    if (!allowed(event)) return false;
    try {
      store.setUser(id);
      return true;
    } catch {
      return false;
    }
  });
  // Caveat: Electron does not await before-quit, so a write still pending at a crash or a kill,
  // or one the exit outruns, loses at most the last WRITE_DELAY_MS of visits.
  app.on("before-quit", () => { store.flush(); });

  return {
    visit: (url) => send(store.visit(url)),
    retitle: (url, title) => send(store.retitle(url, title)),
    flush: () => store.flush(),
  };
}

module.exports = { startBrowsingHistory };
