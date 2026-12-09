"use strict";
// A secret file is the owner's alone: mode 0600 on POSIX. Windows has no POSIX modes (stat says
// 0666 for any writable file); there the per-user profile's ACL is what keeps the file private.
const assert = require("node:assert/strict");
const fs = require("node:fs");

function assertOwnerOnly(file) {
  if (process.platform === "win32") return;
  assert.equal(fs.statSync(file).mode & 0o777, 0o600, `${file} is not 0600`);
}

module.exports = { assertOwnerOnly };
