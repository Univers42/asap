"use strict";
// The files edition is opt-in until ADR 0092's gates pass (F14): the env wins, then desktop-config.json.
const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { wantsFilesEdition } = require("../desktop-files-edition");

describe("wantsFilesEdition", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "asap-edition-"));
  const baked = path.join(dir, "desktop-config.json");
  fs.writeFileSync(baked, JSON.stringify({ baasUrl: "", localStore: "files" }));
  it("is off with no env and no baked key", () => {
    assert.equal(wantsFilesEdition({}, path.join(dir, "missing.json")), false);
  });
  it("follows the baked key, and the env overrides it both ways", () => {
    assert.equal(wantsFilesEdition({}, baked), true);
    assert.equal(wantsFilesEdition({ ASAP_LOCAL_STORE: "postgres" }, baked), false);
    assert.equal(wantsFilesEdition({ ASAP_LOCAL_STORE: "files" }, path.join(dir, "missing.json")), true);
  });
});
