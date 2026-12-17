"use strict";

// A small JSON file only main writes: what reads as absent, and how it is replaced.
const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { readOwnerFile, replaceOwnerFile } = require("../desktop-owner-file");
const { assertOwnerOnly } = require("./owner-only");

function tempDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "owner-file-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, "setting.json");
  return { dir, file, paths: { file, temp: `${file}.tmp` } };
}

describe("an owner-only setting file", () => {
  it("is written 0600 and read back", (t) => {
    const { file, paths } = tempDir(t);
    assert.equal(readOwnerFile(file, fs, 64), null);
    replaceOwnerFile(paths, { on: true }, fs);
    assertOwnerOnly(file);
    assert.deepEqual(readOwnerFile(file, fs, 64), { on: true });
  });

  it("reads a symlink, an oversized file or bad JSON as absent", { skip: process.platform === "win32" && "symlinks need privilege on Windows" }, (t) => {
    const { dir, file } = tempDir(t);
    const target = path.join(dir, "elsewhere.json");
    fs.writeFileSync(target, JSON.stringify({ on: true }));
    fs.symlinkSync(target, file);
    assert.equal(readOwnerFile(file, fs, 64), null);
    fs.rmSync(file);
    fs.writeFileSync(file, JSON.stringify({ on: true, pad: "x".repeat(64) }));
    assert.equal(readOwnerFile(file, fs, 64), null);
    fs.writeFileSync(file, "{");
    assert.equal(readOwnerFile(file, fs, 64), null);
  });

  it("removes whatever sits at the temp path instead of writing through it", { skip: process.platform === "win32" && "symlinks need privilege on Windows" }, (t) => {
    const { dir, file, paths } = tempDir(t);
    const victim = path.join(dir, "victim");
    fs.writeFileSync(victim, "kept");
    fs.symlinkSync(victim, paths.temp);
    replaceOwnerFile(paths, { on: false }, fs);
    assert.equal(fs.readFileSync(victim, "utf8"), "kept");
    assert.deepEqual(readOwnerFile(file, fs, 64), { on: false });
  });
});
