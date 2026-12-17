"use strict";
// The see-through main window, macOS only: "off" is the opaque window, "thin" is under-window
// vibrancy behind a clear background. Main alone holds the mode and stores it in
// userData/window-glass.json; the page learns it through the preload. Only the window createWindow
// restored is ever changed: the guarded IPC's current() window is refused when it is another one
// (a remote profile sits in the same slot).
const path = require("node:path");
const { readOwnerFile, replaceOwnerFile, discardTemp } = require("./desktop-owner-file");

const OPAQUE_BACKGROUND = "#111317";
const CLEAR_BACKGROUND = "#00000000";
// The stored file is {"mode":"thin"} or {"mode":"off"}; anything longer was not written here.
const MAX_STORED_BYTES = 64;
// WHY: page script calling set() in a loop would repaint the window and rewrite the file on main's
// thread without a pause. Caveat: time-based, so a second real change inside this span is refused
// (the page keeps the mode main reports and the owner flips the switch again).
const MIN_CHANGE_INTERVAL_MS = 250;
const isMode = (value) => value === "off" || value === "thin";

function paint(win, mode) {
  if (mode === "thin") {
    win.setBackgroundColor(CLEAR_BACKGROUND);
    win.setVibrancy("under-window");
  } else {
    win.setVibrancy(null);
    win.setBackgroundColor(OPAQUE_BACKGROUND);
  }
}

// A symlink, a named pipe or a device at the path reads as off (desktop-owner-file.js).
function readMode(file, fs) {
  const { mode } = readOwnerFile(file, fs, MAX_STORED_BYTES) || {};
  return isMode(mode) ? mode : "off";
}

function createWindowGlass({ platform, fs, userData, now = Date.now }) {
  const supported = platform === "darwin";
  const file = path.join(userData, "window-glass.json");
  const paths = { file, temp: `${file}.${process.pid}.tmp` };
  let applied = "off";
  let owned = null;
  let changedAt = null;
  return {
    supported,
    get: () => applied,
    // Before the window shows: a stored thin paints it, off leaves the opaque window as built.
    // The window restored here is the only one set() will touch afterwards.
    restore(win) {
      owned = win;
      applied = supported ? readMode(file, fs) : "off";
      if (applied === "thin") paint(win, "thin");
    },
    // The window changes first and the file second; a failed write puts the window back. Temp then
    // rename, so a write cut short by a full disk leaves the old file, which then still names the
    // mode the window was put back to.
    set(win, mode) {
      if (!supported || !isMode(mode) || win !== owned) return { ok: false, mode: applied };
      if (mode === applied) return { ok: true, mode };
      const at = now();
      if (changedAt !== null && at - changedAt < MIN_CHANGE_INTERVAL_MS) return { ok: false, mode: applied };
      changedAt = at;
      paint(win, mode);
      try {
        replaceOwnerFile(paths, { mode }, fs);
      } catch {
        paint(win, applied);
        discardTemp(paths.temp, fs);
        return { ok: false, mode: applied };
      }
      applied = mode;
      return { ok: true, mode };
    },
  };
}

module.exports = { createWindowGlass, OPAQUE_BACKGROUND, MIN_CHANGE_INTERVAL_MS };
