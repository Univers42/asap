"use strict";

function createAppShortcuts({ app, globalShortcut, BrowserWindow }) {
  const handlers = new Map();
  const owned = new Set();
  let disposed = false;

  function register(key, handler) {
    // Another copy may still own the key until its deferred blur runs.
    if (!owned.has(key) && globalShortcut.register(key, handler)) owned.add(key);
  }

  function release() {
    for (const key of owned) globalShortcut.unregister(key);
    owned.clear();
  }

  function focus() {
    handlers.forEach((handler, key) => register(key, handler));
  }

  function blur() {
    // Switching ASAP windows can leave a gap between blur and focus.
    setImmediate(() => {
      if (!disposed && !BrowserWindow.getFocusedWindow()) release();
    });
  }

  app.on("browser-window-focus", focus);
  app.on("browser-window-blur", blur);
  return {
    set(key, handler) {
      if (disposed) return;
      handlers.set(key, handler);
      if (owned.delete(key)) globalShortcut.unregister(key);
      if (BrowserWindow.getFocusedWindow()) register(key, handler);
    },
    dispose() {
      disposed = true;
      app.off("browser-window-focus", focus);
      app.off("browser-window-blur", blur);
      release();
      handlers.clear();
    },
  };
}

module.exports = { createAppShortcuts };
