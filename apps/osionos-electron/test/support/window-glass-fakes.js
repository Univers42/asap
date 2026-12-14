"use strict";
// What the window glass tests share: a window that records its calls, a file system on the same
// log, and a glass as createWindow leaves it (restored), with a clock the test moves.
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { createWindowGlass, OPAQUE_BACKGROUND, MIN_CHANGE_INTERVAL_MS } = require("../../desktop-window-glass");

const THIN = [["setBackgroundColor", "#00000000"], ["setVibrancy", "under-window"]];
const OFF = [["setVibrancy", null], ["setBackgroundColor", OPAQUE_BACKGROUND]];
// Records every window call with all its arguments, so a test sees that setVibrancy gets no options.
function fakeWindow(log = []) {
  return {
    log,
    setVibrancy: (...args) => log.push(["setVibrancy", ...args]),
    setBackgroundColor: (...args) => log.push(["setBackgroundColor", ...args]),
  };
}
const userData = () => fs.mkdtempSync(path.join(os.tmpdir(), "window-glass-"));
const stored = (dir) => path.join(dir, "window-glass.json");
const temp = (dir) => `${stored(dir)}.${process.pid}.tmp`;
const TEMP_GONE = ["rm", "window-glass.json.tmp"];
const WRITTEN = (mode) => [TEMP_GONE, ["write", "window-glass.json.tmp", JSON.stringify({ mode }), { mode: 0o600, flag: "wx" }], ["rename", "window-glass.json"]];
// A glass over the new main window, as createWindow leaves it: restored, with a clock the test moves.
function restored({ fs: files, dir = "/u", log = [], platform = "darwin" }) {
  const clock = { at: 1000 };
  const glass = createWindowGlass({ platform, fs: files, userData: dir, now: () => clock.at });
  const win = fakeWindow(log);
  glass.restore(win);
  return { glass, win, clock, later: () => { clock.at += MIN_CHANGE_INTERVAL_MS; } };
}
// A fake fs on the same log as the window, so the order of paint and write is visible.
function loggingFs(log, { fail = null } = {}) {
  return {
    lstatSync: () => { throw Object.assign(new Error("missing"), { code: "ENOENT" }); },
    readFileSync: () => { throw new Error("read with no regular file there"); },
    writeFileSync: (file, text, options) => {
      if (fail) throw Object.assign(new Error(fail), { code: fail });
      log.push(["write", path.basename(file).replace(/\.\d+\.tmp$/, ".tmp"), text, options]);
    },
    renameSync: (from, to) => log.push(["rename", path.basename(to)]),
    rmSync: (file) => log.push(["rm", path.basename(file).replace(/\.\d+\.tmp$/, ".tmp")]),
  };
}

module.exports = { THIN, OFF, TEMP_GONE, WRITTEN, fakeWindow, loggingFs, userData, stored, temp, restored };
