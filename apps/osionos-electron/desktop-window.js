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
function toggleMaximize(win, workArea, defaultSize = { width: 1280, height: 832 }) {
  const bounds = win.getBounds();
  if (!win.isMaximized() && !fillsWorkArea(bounds, workArea)) {
    restoreBounds.set(win, bounds);
    win.maximize();
    return "maximized";
  }
  if (win.isMaximized()) win.unmaximize();
  if (fillsWorkArea(win.getBounds(), workArea)) {
    const width = Math.min(defaultSize.width, workArea.width);
    const height = Math.min(defaultSize.height, workArea.height);
    const centered = { x: workArea.x + Math.round((workArea.width - width) / 2), y: workArea.y + Math.round((workArea.height - height) / 2), width, height };
    win.setBounds(restoreBounds.get(win) || centered);
  }
  restoreBounds.delete(win);
  return "restored";
}

module.exports = { toggleMaximize, fillsWorkArea };
