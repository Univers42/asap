"use strict";

const { describe, it, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { documentsOverride } = require("../desktop-documents-dir");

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
