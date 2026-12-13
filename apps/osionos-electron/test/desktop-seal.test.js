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

test("remembers a decrypt refusal for that safeStorage object without calling decryptString again", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "seal-lock-"));
  try {
    const sealed = path.join(dir, "mounts.json");
    const other = path.join(dir, "systems.json");
    const plain = path.join(dir, "plain.json");
    fs.writeFileSync(sealed, "safeStorage:v1:AAAA", { mode: 0o600 });
    fs.writeFileSync(other, "safeStorage:v1:BBBB", { mode: 0o600 });
    fs.writeFileSync(plain, "{\"ok\":true}", { mode: 0o600 });
    let decrypts = 0;
    const locked = {
      isEncryptionAvailable: () => true,
      getSelectedStorageBackend: () => "keychain",
      encryptString: (t) => Buffer.from(t),
      decryptString: () => { decrypts += 1; throw new Error("User denied secret"); },
    };
    assert.throws(() => sealedFiles(locked).read(sealed), (e) => e.code === "KEYCHAIN_LOCKED" && e.status === 503 && !e.message.includes("User denied"));
    assert.throws(() => sealedFiles(locked).read(other), (e) => e.code === "KEYCHAIN_LOCKED" && e.status === 503 && !e.message.includes("User denied"));
    assert.equal(decrypts, 1);
    assert.deepEqual(sealedFiles(locked).read(plain), { text: "{\"ok\":true}", sealed: false });
    assert.equal(sealedFiles(locked).read(path.join(dir, "absent.json")), null);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("after a successful decrypt, a damaged file throws without latching the keychain", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "seal-damaged-"));
  try {
    const fileA = path.join(dir, "mounts.json");
    const fileB = path.join(dir, "ai-provider.json");
    fs.writeFileSync(fileA, `safeStorage:v1:${Buffer.from("ok:mounts").toString("base64")}`, { mode: 0o600 });
    fs.writeFileSync(fileB, `safeStorage:v1:${Buffer.from("bad:provider").toString("base64")}`, { mode: 0o600 });
    let decryptsB = 0;
    const storage = {
      isEncryptionAvailable: () => true,
      getSelectedStorageBackend: () => "keychain",
      encryptString: (t) => Buffer.from(t),
      decryptString(buf) {
        const text = buf.toString("utf8");
        if (text.startsWith("bad:")) {
          decryptsB += 1;
          throw new Error("corrupt ciphertext secret");
        }
        return text;
      },
    };
    assert.equal(sealedFiles(storage).read(fileA).text, "ok:mounts");
    assert.throws(
      () => sealedFiles(storage).read(fileB),
      (e) => e.code !== "KEYCHAIN_LOCKED" && e.status === 500 && !e.message.includes("corrupt ciphertext"),
    );
    assert.equal(sealedFiles(storage).read(fileA).text, "ok:mounts");
    assert.throws(() => sealedFiles(storage).read(fileB), (e) => e.code !== "KEYCHAIN_LOCKED");
    assert.equal(decryptsB, 2);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
