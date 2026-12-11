"use strict";
// The custom title bar's maximize button. WHY: on macOS a frameless window's isMaximized() stays
// false after maximize() (measured on the Mac 2026-12-11, Electron 44.8, CI build 48806405175:
// the second click maximized again instead of restoring), so a window that fills its display's
// work area also counts as maximized, and it is restored to the bounds saved before maximizing.

const restoreBounds = new WeakMap();

function fillsWorkArea(bounds, area) {
  return bounds.x === area.x && bounds.y === area.y && bounds.width === area.width && bounds.height === area.height;
}

// Caveat: a window the user dragged to exactly the work area by hand reads as maximized, so the
// button restores it (to the saved bounds, or the default size centered) instead of doing nothing.
// WHY 0.9: on a display smaller than the default size the window opens filling the work area, and
// restoring to the default clamped to that area changed nothing (CI run 48815226564, 1024x768).
function toggleMaximize(win, workArea, defaultSize = { width: 1280, height: 832 }) {
  const bounds = win.getBounds();
  if (!win.isMaximized() && !fillsWorkArea(bounds, workArea)) {
    restoreBounds.set(win, bounds);
    win.maximize();
    return "maximized";
  }
  if (win.isMaximized()) win.unmaximize();
  if (fillsWorkArea(win.getBounds(), workArea)) {
    const width = Math.min(defaultSize.width, Math.round(workArea.width * 0.9));
    const height = Math.min(defaultSize.height, Math.round(workArea.height * 0.9));
    const centered = { x: workArea.x + Math.round((workArea.width - width) / 2), y: workArea.y + Math.round((workArea.height - height) / 2), width, height };
    win.setBounds(restoreBounds.get(win) || centered);
  }
  restoreBounds.delete(win);
  return "restored";
}

function isMaximizedLike(win, workArea) {
  return win.isMaximized() || win.isFullScreen() || fillsWorkArea(win.getBounds(), workArea);
}

// Sends the window's maximized state (the toggle's own reading of it) to the title bar on each
// change, and again after every page load, so its button shows maximize or restore. Returns the
// unsubscribe function.
function reportMaximized(win, areaOf, send) {
  let last = null;
  const update = (force) => {
    if (win.isDestroyed()) return;
    const now = isMaximizedLike(win, areaOf(win));
    if (now === last && !force) return;
    last = now;
    send(now);
  };
  const onChange = () => update(false);
  const onLoad = () => update(true);
  const events = ["maximize", "unmaximize", "resize", "enter-full-screen", "leave-full-screen"];
  for (const name of events) win.on(name, onChange);
  win.webContents.on("did-finish-load", onLoad);
  return () => {
    for (const name of events) win.removeListener(name, onChange);
    win.webContents.removeListener("did-finish-load", onLoad);
  };
}

module.exports = { toggleMaximize, fillsWorkArea, isMaximizedLike, reportMaximized };
