"use strict";
// MS10: the pid file the machine links leave behind and the launch-time reaper that reads it.
// The reaper may only kill a pid whose command line is still our ssh for that machine.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const load = () => import("../native/machinePids.mjs");

function tempDataDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "asap-pids-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

const sshLine = (id) => ["/usr/bin/ssh", "-F", "/dev/null", "-o", `HostKeyAlias=asap-${id}`, "-s", "-p", "22", "u@h", "sftp"];

test("the pid file is private, lists the live children, and is removed when none is left", async (t) => {
  const { recordPids, pidFile } = await load();
  const dataDir = tempDataDir(t);
  recordPids(dataDir, "m1", [101, 102]);
  const file = pidFile(dataDir, "m1");
  assert.equal(file, path.join(dataDir, "machines", "m1.pids"));
  assert.equal(fs.readFileSync(file, "utf8"), "101\n102\n");
  if (process.platform !== "win32") {
    assert.equal(fs.statSync(file).mode & 0o777, 0o600);
    assert.equal(fs.statSync(path.dirname(file)).mode & 0o777, 0o700);
  }
  recordPids(dataDir, "m1", []);
  assert.equal(fs.existsSync(file), false);
});

test("MS10: the reaper kills our ssh and leaves a reused pid, another machine's ssh and junk alone", async (t) => {
  const { recordPids, reapOrphans, pidFile } = await load();
  const dataDir = tempDataDir(t);
  recordPids(dataDir, "m1", [201, 202, 203, 204, 205]);
  recordPids(dataDir, "m2", [301]);
  fs.appendFileSync(pidFile(dataDir, "m1"), "-1\nnot-a-pid\n0\n");
  const lines = {
    201: sshLine("m1"),
    202: ["/usr/bin/vim", "HostKeyAlias=asap-m1"],
    203: sshLine("m2"),
    204: null,
    205: ["/usr/bin/ssh", "-o", "HostKeyAlias=asap-m10"],
    301: sshLine("m2"),
  };
  const killed = [];
  const result = await reapOrphans(dataDir, {
    platform: "linux",
    readCmdline: async (pid) => lines[pid] ?? null,
    kill: (pid, signal) => killed.push([pid, signal]),
  });
  assert.deepEqual(killed.sort((a, b) => a[0] - b[0]), [[201, "SIGKILL"], [301, "SIGKILL"]]);
  assert.deepEqual(result.sort(), [201, 301]);
  assert.deepEqual(fs.readdirSync(path.join(dataDir, "machines")), [], "every pid file is consumed");
});

test("MS10: a kill that races the pid's own exit is not an error", async (t) => {
  const { recordPids, reapOrphans } = await load();
  const dataDir = tempDataDir(t);
  recordPids(dataDir, "m1", [201]);
  const result = await reapOrphans(dataDir, {
    platform: "linux",
    readCmdline: async () => sshLine("m1"),
    kill: () => { throw Object.assign(new Error("gone"), { code: "ESRCH" }); },
  });
  assert.deepEqual(result, []);
});

test("the reaper on a data folder with no machines folder does nothing", async (t) => {
  const { reapOrphans } = await load();
  assert.deepEqual(await reapOrphans(tempDataDir(t), { readCmdline: async () => { throw new Error("must not read"); } }), []);
});

test("the default command-line reader sees this very process", { skip: process.platform === "win32" && "no /proc or ps on Windows" }, async () => {
  const { readCmdline } = await load();
  const argv = await readCmdline(process.pid);
  assert.equal(path.basename(argv[0]).startsWith("node"), true, String(argv[0]));
  assert.equal(await readCmdline(2 ** 22 + 12345), null);
  // The macOS reader is ps, which procps on Linux answers with the same flags.
  const viaPs = await readCmdline(process.pid, "darwin");
  assert.equal(path.basename(viaPs[0]).startsWith("node"), true, String(viaPs[0]));
  assert.equal(await readCmdline(2 ** 22 + 12345, "darwin"), null);
});
