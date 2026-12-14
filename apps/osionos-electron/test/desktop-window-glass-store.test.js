"use strict";
// The see-through window's stored mode (ruling "glass kit 2", G2-24, and the security read of
// 2026-12-14): what is read, how it is written, and how often it may change.

const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { createWindowGlass } = require("../desktop-window-glass");
const { assertOwnerOnly } = require("./owner-only");
const { THIN, OFF, TEMP_GONE, WRITTEN, fakeWindow, loggingFs, userData, stored, temp, restored } = require("./support/window-glass-fakes");

describe("the window glass store (G2-24)", () => {
  it("a missing or corrupt file, or an unknown mode in it, reads as off and paints nothing", () => {
    for (const text of [null, "{not json", "", '{"mode":"THIN"}', "{}", '"thin"', "null"]) {
      const dir = userData();
      if (text !== null) fs.writeFileSync(stored(dir), text);
      const glass = createWindowGlass({ platform: "darwin", fs, userData: dir });
      const win = fakeWindow();
      glass.restore(win);
      assert.equal(glass.get(), "off", String(text));
      assert.deepEqual(win.log, [], String(text));
    }
  });

  it("writes userData/window-glass.json with mode 0600, only after the window has changed", () => {
    const dir = userData();
    const { glass, win } = restored({ fs, dir });
    assert.deepEqual(glass.set(win, "thin"), { ok: true, mode: "thin" });
    assert.deepEqual(JSON.parse(fs.readFileSync(stored(dir), "utf8")), { mode: "thin" });
    assertOwnerOnly(stored(dir));
    assert.deepEqual(fs.readdirSync(dir), ["window-glass.json"], "no temp file is left");
    const log = [];
    const ordered = restored({ fs: loggingFs(log), log });
    ordered.glass.set(ordered.win, "thin");
    assert.deepEqual(log, [...THIN, ...WRITTEN("thin")]);
  });

  it("a failed write (ENOSPC) puts the window back and reports the mode still applied", () => {
    const log = [];
    const { glass, win } = restored({ fs: loggingFs(log, { fail: "ENOSPC" }), log });
    assert.deepEqual(glass.set(win, "thin"), { ok: false, mode: "off" });
    assert.deepEqual(log, [...THIN, TEMP_GONE, ...OFF, TEMP_GONE]);
    assert.equal(glass.get(), "off");

    const dir = userData();
    fs.writeFileSync(stored(dir), '{"mode":"thin"}', { mode: 0o600 });
    const full = { ...fs, writeFileSync: () => { throw Object.assign(new Error("ENOSPC"), { code: "ENOSPC" }); } };
    const thin = createWindowGlass({ platform: "darwin", fs: full, userData: dir });
    const shown = fakeWindow();
    thin.restore(shown);
    shown.log.length = 0;
    assert.deepEqual(thin.set(shown, "off"), { ok: false, mode: "thin" });
    assert.deepEqual(shown.log, [...OFF, ...THIN]);
    assert.deepEqual(JSON.parse(fs.readFileSync(stored(dir), "utf8")), { mode: "thin" }, "the old file is intact");
  });

  it("reads only a small regular file: a pipe, a device, a directory or an oversized file is off, unread", () => {
    const unread = (entry) => ({ lstatSync: () => entry, readFileSync: () => { throw new Error("read what is not a small regular file"); } });
    for (const entry of [{ isFile: () => false, size: 0 }, { isFile: () => true, size: 65 }]) {
      const { glass, win } = restored({ fs: unread(entry) });
      assert.equal(glass.get(), "off");
      assert.deepEqual(win.log, []);
    }
    const dir = userData();
    fs.mkdirSync(stored(dir));
    assert.equal(restored({ fs, dir }).glass.get(), "off", "a directory at the path");
    const padded = userData();
    fs.writeFileSync(stored(padded), JSON.stringify({ mode: "thin", pad: "x".repeat(64) }));
    assert.equal(restored({ fs, dir: padded }).glass.get(), "off", "valid JSON, but longer than anything written here");
  });

  it("a symlink at the path reads as off, and one at the temp path is removed, never written through", { skip: process.platform === "win32" }, () => {
    const dir = userData();
    const outside = path.join(userData(), "outside.json");
    fs.writeFileSync(outside, '{"mode":"thin"}');
    fs.symlinkSync(outside, stored(dir));
    assert.equal(restored({ fs, dir }).glass.get(), "off");

    const planted = userData();
    fs.writeFileSync(outside, "outside");
    fs.symlinkSync(outside, temp(planted));
    const { glass, win } = restored({ fs, dir: planted });
    assert.deepEqual(glass.set(win, "thin"), { ok: true, mode: "thin" });
    assert.equal(fs.readFileSync(outside, "utf8"), "outside", "the link's target was not written");
    assert.equal(fs.lstatSync(stored(planted)).isFile(), true, "the stored file is a file, not the planted link");
    assert.deepEqual(JSON.parse(fs.readFileSync(stored(planted), "utf8")), { mode: "thin" });
  });

  it("a leftover temp file does not lend its mode to the stored file, and a directory there fails the change without throwing", () => {
    const dir = userData();
    fs.writeFileSync(temp(dir), "stale", { mode: 0o644 });
    const first = restored({ fs, dir });
    assert.deepEqual(first.glass.set(first.win, "thin"), { ok: true, mode: "thin" });
    assertOwnerOnly(stored(dir));

    const blocked = userData();
    fs.mkdirSync(temp(blocked));
    const { glass, win } = restored({ fs, dir: blocked });
    assert.deepEqual(glass.set(win, "thin"), { ok: false, mode: "off" });
    assert.deepEqual(win.log, [...THIN, ...OFF]);
  });

  it("a second change within the interval is refused untouched, and the mode already applied repaints nothing", () => {
    const log = [];
    const { glass, win, later } = restored({ fs: loggingFs(log), log });
    assert.deepEqual(glass.set(win, "thin"), { ok: true, mode: "thin" });
    log.length = 0;
    assert.deepEqual(glass.set(win, "off"), { ok: false, mode: "thin" }, "too soon");
    assert.deepEqual(glass.set(win, "thin"), { ok: true, mode: "thin" }, "already applied");
    assert.deepEqual(log, []);
    later();
    assert.deepEqual(glass.set(win, "off"), { ok: true, mode: "off" });
    assert.deepEqual(log, [...OFF, ...WRITTEN("off")]);
  });
});

