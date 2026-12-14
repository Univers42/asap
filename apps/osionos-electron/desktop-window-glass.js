"use strict";
// The see-through main window, macOS only: "off" is the opaque window, "thin" is under-window
// vibrancy behind a clear background. Main alone holds the mode and stores it in
// userData/window-glass.json; the page learns it through the preload. Only the window createWindow
// restored is ever changed: the guarded IPC's current() window is refused when it is another one
// (a remote profile sits in the same slot).
const path = require("node:path");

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

// Only a small regular file is read. A symlink, a named pipe or a device at the path reads as
// off: a pipe there would block main in createWindow, before any window exists.
function readMode(file, fs) {
  try {
    const entry = fs.lstatSync(file);
    if (!entry.isFile() || entry.size > MAX_STORED_BYTES) return "off";
    const { mode } = JSON.parse(fs.readFileSync(file, "utf8")) || {};
    return isMode(mode) ? mode : "off";
  } catch {
    return "off";
  }
}

// Whatever sits at the temp path is removed, never written through: "wx" refuses an existing file
// or symlink, so the file that is renamed into place was created here, 0600.
function writeMode({ file, temp }, mode, fs) {
  fs.rmSync(temp, { force: true });
  fs.writeFileSync(temp, JSON.stringify({ mode }), { mode: 0o600, flag: "wx" });
  fs.renameSync(temp, file);
}

function discard(temp, fs) {
  try {
    fs.rmSync(temp, { force: true });
  } catch {
    // A directory at the temp path: it stays, and every later write fails on it and answers ok: false.
  }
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
        writeMode(paths, mode, fs);
      } catch {
        paint(win, applied);
        discard(paths.temp, fs);
        return { ok: false, mode: applied };
      }
      applied = mode;
      return { ok: true, mode };
    },
  };
}

module.exports = { createWindowGlass, OPAQUE_BACKGROUND, MIN_CHANGE_INTERVAL_MS };
