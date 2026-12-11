"use strict";
// Owner-only files sealed with Electron safeStorage (the OS keychain) when it is a real keychain.
// "basic_text" on Linux is not one: the file is then plain text, still 0600, and callers disclose
// it (`sealed: false`) before the owner saves a secret (groot ADR 0091 L20, ADR 0094 L6).
const { readFileSync, writeFileSync, mkdirSync } = require("node:fs");
const path = require("node:path");

const SEALED = "safeStorage:v1:";

function sealedFiles(safeStorage) {
  const usable = () => Boolean(safeStorage?.isEncryptionAvailable?.()) && safeStorage.getSelectedStorageBackend?.() !== "basic_text";
  return {
    get sealed() { return usable(); },
    // null when the file is absent or unreadable; a sealed file is opened whatever the backend now says.
    read(file) {
      let raw;
      try { raw = readFileSync(file, "utf8"); } catch { return null; }
      if (!raw.startsWith(SEALED)) return { text: raw, sealed: false };
      return { text: safeStorage.decryptString(Buffer.from(raw.slice(SEALED.length), "base64")), sealed: true };
    },
    // Returns whether the text went through the keychain.
    write(file, text) {
      const sealed = usable();
      mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
      writeFileSync(file, sealed ? SEALED + safeStorage.encryptString(text).toString("base64") : text, { mode: 0o600 });
      return sealed;
    },
  };
}

module.exports = { sealedFiles };
