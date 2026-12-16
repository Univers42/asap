"use strict";

const { describe, it, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { documentsOverride, firstWorkspaceDir } = require("../desktop-documents-dir");

describe("documentsOverride", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "desktop-documents-"));
  after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, "file");
  fs.writeFileSync(file, "");

  for (const [label, value, expected, reason] of [
    ["unset", undefined, null],
    ["empty", "", null],
    ["relative", "documents", null, "is not absolute"],
    ["missing", path.join(dir, "missing"), null, "does not exist"],
    ["file", file, null, "is not a directory"],
    ["directory", dir, dir],
  ]) {
    it(label, () => {
      const env = value === undefined ? {} : { ASAP_DOCUMENTS_DIR: value };
      const warnings = [];
      assert.equal(documentsOverride(env, fs, (message) => warnings.push(message)), expected);
      assert.deepEqual(warnings, reason ? [`ASAP_DOCUMENTS_DIR ${reason}`] : []);
    });
  }
});

describe("firstWorkspaceDir (asap #254)", () => {
  it("on macOS is ASAP beside Documents, so a first start never touches Documents", () => {
    assert.equal(firstWorkspaceDir("darwin", "/Users/o/Documents", null), path.join("/Users/o", "ASAP"));
  });

  it("follows a test copy's fixed home, and leaves an ASAP_DOCUMENTS_DIR override alone", () => {
    assert.equal(firstWorkspaceDir("darwin", "/scratch/home/Documents", null), path.join("/scratch/home", "ASAP"));
    assert.equal(firstWorkspaceDir("darwin", "/scratch/docs", "/scratch/docs"), null);
  });

  it("is null elsewhere: Linux and Windows keep Documents/ASAP", () => {
    assert.equal(firstWorkspaceDir("linux", "/home/o/Documents", null), null);
    assert.equal(firstWorkspaceDir("win32", "C:\\Users\\o\\Documents", null), null);
  });
});
