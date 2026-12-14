"use strict";
// MS43 against real OpenSSH: the probe that found F-A (pinprobe2) kept as a test. The owner verified
// an ed25519 key; a server answering that address with an RSA key on its own must fail key exchange,
// before any login is attempted, because ssh is offered the pinned type only.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawn } = require("node:child_process");
const { startSshd, sshdSkipReason } = require("./support/sshd-fixture.js");
const { defer } = require("./support/defer.js");

const SKIP = { skip: sshdSkipReason() ?? false, timeout: 30_000 };
const CHILD_ENV = { PATH: process.env.PATH, HOME: process.env.HOME };
const LOGIN = /userauth|Accepted|Failed/;

function exitOf(argv) {
  return new Promise((resolve) => {
    const child = spawn("/usr/bin/ssh", argv, { stdio: ["pipe", "ignore", "ignore"], env: CHILD_ENV });
    child.once("exit", (code) => resolve(code));
  });
}

function settled(link, ms = 9000) {
  return new Promise((resolve, reject) => {
    const done = (status) => { if (status.state !== "connecting") { clearTimeout(timer); off(); resolve(status); } };
    const timer = setTimeout(() => { off(); reject(new Error(`still ${link.state().state} after ${ms} ms`)); }, ms);
    const off = link.onState(done);
    done(link.state());
  });
}

// The attacker: an authorized sshd serving a 2048-bit RSA host key alone, DEBUG1 log to a file (had
// key exchange passed, the log would show the login as Accepted). The record pins an ed25519 key.
async function attackerCase(t) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "asap-pin-sshd-"));
  defer(t, () => fs.rmSync(base, { recursive: true, force: true }));
  const logFile = path.join(base, "attacker.log");
  const attacker = await startSshd({ hostKeyType: "rsa", logFile });
  defer(t, () => attacker.stop());
  const dataDir = path.join(base, "data");
  const machine = { id: "m1", ssh: { user: os.userInfo().username, port: attacker.port, hostKeys: [attacker.wrongHostKeyLine],
    routes: [{ id: "r1", name: "Route r1", host: "127.0.0.1" }] } };
  const { createMachineLink } = await import("../native/machineLink.mjs");
  const link = () => {
    const made = createMachineLink({ machine, dataDir, env: CHILD_ENV, extraArgs: attacker.identityArgs });
    defer(t, () => made.stop());
    return made;
  };
  return { attacker, machine, dataDir, logFile, link };
}

test("MS43: the attacker's RSA key served on its own → exit 255, no route, and no login line in its sshd log", SKIP, async (t) => {
  const { attacker, machine, dataDir, logFile, link } = await attackerCase(t);
  const { sshArgv, writeKnownHosts } = await import("../native/sshArgv.mjs");
  const argv = [...attacker.identityArgs, ...sshArgv(machine, machine.ssh.routes[0], writeKnownHosts(dataDir, machine))];
  assert.deepEqual(argv.filter((arg) => arg.startsWith("HostKeyAlgorithms=")), ["HostKeyAlgorithms=ssh-ed25519"]);
  assert.equal(await exitOf(argv), 255);
  const status = await settled(link());
  assert.equal(status.route, null);
  assert.notEqual(status.state, "ready");
  const log = fs.readFileSync(logFile, "utf8");
  assert.match(log, /debug1: /);
  assert.deepEqual(log.split("\n").filter((line) => LOGIN.test(line)), []);
});

// ssh reports a host-key type mismatch through logdie, at INFO; the ruled LogLevel=ERROR (MS4)
// silences it (probed on OpenSSH 9.6: stderr is empty, exit 255), so the link reads offline. Naming
// it key-changed needs a ruling on LogLevel, not a guess from an empty stderr.
test("MS43: the same refusal is named key-changed", { ...SKIP, todo: "ruled LogLevel=ERROR hides 'no matching host key type found'" }, async (t) => {
  const { link } = await attackerCase(t);
  assert.deepEqual(await settled(link()), { state: "key-changed", route: null });
});
