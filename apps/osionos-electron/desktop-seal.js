"use strict";
// Owner-only files sealed with Electron safeStorage (the OS keychain) when it is a real keychain.
// "basic_text" on Linux is not one: the file is then plain text, still 0600, and callers disclose
// it (`sealed: false`) before the owner saves a secret (groot ADR 0091 L20, ADR 0094 L6).
const { readFileSync, writeFileSync, renameSync, mkdirSync } = require("node:fs");
const path = require("node:path");

const SEALED = "safeStorage:v1:";
const LOCKED_MESSAGE = "The keychain did not open ASAP's saved databases. Quit ASAP, open it again and choose Allow.";
// Remember a refused safeStorage object for the life of the process so a Deny prompts once (KA4).
// A successful decrypt proves the keychain is open for this process; a later throw is one bad file.
const lockedStorage = new WeakSet();
const unlockedStorage = new WeakSet();

function lockedError() {
  return Object.assign(new Error(LOCKED_MESSAGE), { code: "KEYCHAIN_LOCKED", status: 503 });
}

function unreadableError(file) {
  return Object.assign(new Error(`${path.basename(file)} cannot be opened; ASAP leaves it as it is.`), { status: 500 });
}

function sealedFiles(safeStorage) {
  const usable = () => Boolean(safeStorage?.isEncryptionAvailable?.()) && safeStorage.getSelectedStorageBackend?.() !== "basic_text";
  return {
    get sealed() { return usable(); },
    // null when the file is absent; a sealed file is opened whatever the backend now says.
    read(file) {
      let raw;
      try { raw = readFileSync(file, "utf8"); } catch { return null; }
      if (!raw.startsWith(SEALED)) return { text: raw, sealed: false };
      if (safeStorage && lockedStorage.has(safeStorage)) throw lockedError();
      try {
        const text = safeStorage.decryptString(Buffer.from(raw.slice(SEALED.length), "base64"));
        if (safeStorage) unlockedStorage.add(safeStorage);
        return { text, sealed: true };
      } catch {
        if (safeStorage && unlockedStorage.has(safeStorage)) throw unreadableError(file);
        // Caveat: a first sealed file that is damaged is reported as a locked keychain (the
        // two cannot be told apart from decryptString's error); nothing is written either way.
        if (safeStorage) lockedStorage.add(safeStorage);
        throw lockedError();
      }
    },
    // Returns whether the text went through the keychain.
    write(file, text) {
      const sealed = usable();
      mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
      // Temp then rename: a crash mid-write must leave the old file, never half a sealed one
      // (a truncated sealed file no longer decrypts, which loses every stored secret in it).
      const temp = `${file}.${process.pid}.tmp`;
      writeFileSync(temp, sealed ? SEALED + safeStorage.encryptString(text).toString("base64") : text, { mode: 0o600 });
      renameSync(temp, file);
      return sealed;
    },
  };
}

module.exports = { sealedFiles, LOCKED_MESSAGE };
