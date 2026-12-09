"use strict";
// The Linux launcher (linux-launcher.js): --no-sandbox only where Chromium's sandbox cannot start.
const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { execFileSync } = require("node:child_process");
const { installLauncher } = require("../linux-launcher");

const LINUX = { skip: process.platform !== "linux" && "the launcher is a Linux shell script" };

// A packaged dir whose "Electron" prints its arguments, and an `unshare` stub that succeeds or not.
function packaged(unshareWorks) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "asap-launcher-"));
  fs.writeFileSync(path.join(dir, "osionos"), '#!/bin/sh\necho "$*"\n', { mode: 0o755 });
  fs.writeFileSync(path.join(dir, "chrome-sandbox"), "", { mode: 0o755 });
  const stubs = path.join(dir, "stubs");
  fs.mkdirSync(stubs);
  fs.writeFileSync(path.join(stubs, "unshare"), `#!/bin/sh\nexit ${unshareWorks ? 0 : 1}\n`, { mode: 0o755 });
  installLauncher(dir, "osionos");
  const run = (...args) => execFileSync(path.join(dir, "osionos"), args, { env: { ...process.env, PATH: `${stubs}:${process.env.PATH}` }, encoding: "utf8" }).trim();
  return { dir, run };
}

describe("linux launcher", () => {
  it("passes --no-sandbox when neither the helper nor user namespaces can sandbox", LINUX, () => {
    assert.equal(packaged(false).run("a b", "c"), "--no-sandbox a b c");
  });

  it("keeps the sandbox when user namespaces work", LINUX, () => {
    assert.equal(packaged(true).run("x"), "x");
  });

  it("moves Electron aside and leaves an executable launcher", LINUX, () => {
    const { dir } = packaged(true);
    assert.ok(fs.existsSync(path.join(dir, "osionos.bin")));
    assert.ok(fs.statSync(path.join(dir, "osionos")).mode & 0o111);
  });
});
