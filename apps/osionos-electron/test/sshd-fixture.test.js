"use strict";
// The sshd fixture's log file: the machines smoke reads one to prove a route that answered as
// another machine saw no login attempt (ruling machines-ssh MS34), so the file must hold DEBUG1 lines.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { startSshd, sshdSkipReason } = require("./support/sshd-fixture.js");

test("logFile sends sshd's DEBUG1 lines to that file instead of stderr", { skip: sshdSkipReason() ?? false }, async (t) => {
  const dir = fs.mkdtempSync(path.join(process.env.TMPDIR || "/tmp", "asap-sshd-log-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const logFile = path.join(dir, "sshd.log");
  const sshd = await startSshd({ logFile });
  t.after(() => sshd.stop());
  assert.match(fs.readFileSync(logFile, "utf8"), /debug1: /);
  assert.equal(sshd.log(), "");
});
