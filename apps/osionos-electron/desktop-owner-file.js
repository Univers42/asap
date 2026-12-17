"use strict";
// One small JSON file of the install that only main writes, the owner's alone (0600). fs is
// passed in so a test can log the calls in order.

// The parsed value, or null. Only a small regular file is read: a symlink, a named pipe or a
// device at the path reads as absent, since a pipe there would block main's thread.
function readOwnerFile(file, fs, maxBytes) {
  try {
    const entry = fs.lstatSync(file);
    if (!entry.isFile() || entry.size > maxBytes) return null;
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return null;
  }
}

// Temp then rename, so a write cut short by a full disk leaves the old file. Whatever sits at the
// temp path is removed, never written through: "wx" refuses an existing file or symlink, so the
// file renamed into place was created here, 0600.
function replaceOwnerFile({ file, temp }, value, fs) {
  fs.rmSync(temp, { force: true });
  fs.writeFileSync(temp, JSON.stringify(value), { mode: 0o600, flag: "wx" });
  fs.renameSync(temp, file);
}

function discardTemp(temp, fs) {
  try {
    fs.rmSync(temp, { force: true });
  } catch {
    // A directory at the temp path: it stays, and every later write fails on it.
  }
}

module.exports = { readOwnerFile, replaceOwnerFile, discardTemp };
