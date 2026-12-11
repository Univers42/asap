"use strict";
// Ruling Systems P1, S3: a sealed file is replaced whole or not at all.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { sealedFiles } = require("../desktop-seal");

const keychain = (encryptString) => ({
  isEncryptionAvailable: () => true,
  getSelectedStorageBackend: () => "keychain",
  encryptString,
  decryptString: (buffer) => buffer.toString("utf8"),
});

test("a write that fails leaves the stored file as it was and no temp file behind a later success", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "seal-"));
  const file = path.join(dir, "systems.json");
  const good = sealedFiles(keychain((text) => Buffer.from(text)));
  assert.equal(good.write(file, "first"), true);

  const failing = sealedFiles(keychain(() => { throw new Error("keychain locked"); }));
  assert.throws(() => failing.write(file, "second"), /keychain locked/);
  assert.equal(good.read(file).text, "first");

  good.write(file, "third");
  assert.equal(good.read(file).text, "third");
  assert.deepEqual(fs.readdirSync(dir), ["systems.json"]);
  assert.equal(fs.statSync(file).mode & 0o777, process.platform === "win32" ? fs.statSync(file).mode & 0o777 : 0o600);
  fs.rmSync(dir, { recursive: true });
});
