"use strict";
// One ssh child of the machine link: where ssh is found, the env it sees (MS11), how its stderr
// becomes a state without ever leaving the module (MS12), and the attempt's outcome.
const test = require("node:test");
const assert = require("node:assert/strict");
const { createFakeSpawn, serveSftp, failWith, stall } = require("./support/fake-ssh-child.js");
const { createFakeClock, flush } = require("./support/fake-clock.js");

const load = () => import("../native/sshChild.mjs");

// Real OpenSSH 9.6 text for each failure (probed against the sshd fixture), with the fingerprint
// and paths replaced by recognisable fakes the LEAK checks look for.
const STDERR = {
  "key-changed": "@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@\r\n@    WARNING: REMOTE HOST IDENTIFICATION HAS CHANGED!     @\r\n"
    + "The fingerprint for the ED25519 key sent by the remote host is\r\nSHA256:LeakLeakLeakLeakLeakLeakLeakLeakLeakLeak123.\r\n"
    + "Add correct host key in /home/zz-probe-user/data dir/machines/m1.known_hosts to get rid of this message.\r\n"
    + "Host key for asap-m1 has changed and you have requested strict checking.\r\nHost key verification failed.\r\n",
  "unknown-type": "No ED25519 host key is known for asap-m1 and you have requested strict checking.\r\nHost key verification failed.\r\n",
  "no-type": "Unable to negotiate with 10.0.0.1 port 22: no matching host key type found. Their offer: ssh-rsa\r\n",
  "needs-key": "zz-probe-user@10.0.0.1: Permission denied (publickey).\r\n",
  "needs-key-pw": "zz-probe-user@10.0.0.1: Permission denied (publickey,password).\r\n",
  "no-sftp": "subsystem request failed on channel 0\r\n",
  refused: "ssh: connect to host 10.0.0.1 port 22: Connection refused\r\n",
  timeout: "ssh: connect to host 10.0.0.1 port 22: Connection timed out\r\n",
};
const LEAK = /SHA256|zz-probe-user|known_hosts|10\.0\.0\.1|asap-m1|Permission|channel/;

test("ssh is taken from the system path first, then from absolute PATH entries only", async () => {
  const { resolveSsh } = await load();
  const has = (...files) => (file) => files.includes(file);
  assert.equal(resolveSsh({ platform: "linux", env: { PATH: "/opt/bin" }, exists: has("/usr/bin/ssh", "/opt/bin/ssh") }), "/usr/bin/ssh");
  assert.equal(resolveSsh({ platform: "darwin", env: { PATH: ".:bin:/opt/bin" }, exists: has("./ssh", "bin/ssh", "/opt/bin/ssh") }), "/opt/bin/ssh");
  assert.equal(resolveSsh({ platform: "linux", env: { PATH: "/opt/bin" }, exists: has() }), null);
  const win = { SystemRoot: "C:\\Windows", PATH: "C:\\Tools;.\\here" };
  assert.equal(resolveSsh({ platform: "win32", env: win, exists: has("C:\\Windows\\System32\\OpenSSH\\ssh.exe") }), "C:\\Windows\\System32\\OpenSSH\\ssh.exe");
  assert.equal(resolveSsh({ platform: "win32", env: win, exists: has("C:\\Tools\\ssh.exe", "here\\ssh.exe") }), "C:\\Tools\\ssh.exe");
});

test("MS15: ssh-keyscan is found the way ssh is, beside it in the system folder first", async () => {
  const { resolveSsh } = await load();
  const has = (...files) => (file) => files.includes(file);
  assert.equal(resolveSsh({ name: "ssh-keyscan", platform: "linux", env: { PATH: "/opt/bin" }, exists: has("/usr/bin/ssh-keyscan", "/opt/bin/ssh-keyscan") }), "/usr/bin/ssh-keyscan");
  assert.equal(resolveSsh({ name: "ssh-keyscan", platform: "linux", env: { PATH: "bin:/opt/bin" }, exists: has("bin/ssh-keyscan", "/opt/bin/ssh-keyscan") }), "/opt/bin/ssh-keyscan");
  assert.equal(resolveSsh({ name: "ssh-keyscan", platform: "linux", env: { PATH: "/opt/bin" }, exists: has("/usr/bin/ssh") }), null);
  const win = { SystemRoot: "C:\\Windows", PATH: "C:\\Tools" };
  assert.equal(resolveSsh({ name: "ssh-keyscan", platform: "win32", env: win, exists: has("C:\\Windows\\System32\\OpenSSH\\ssh-keyscan.exe") }), "C:\\Windows\\System32\\OpenSSH\\ssh-keyscan.exe");
});

test("MS11: the ssh child sees the allowlist and SSH_AUTH_SOCK only, never an askpass or a display", async () => {
  const { sshEnv } = await load();
  const parent = {
    PATH: "/usr/bin", HOME: "/home/u", LANG: "C.UTF-8", TMPDIR: "/t", SSH_AUTH_SOCK: "/run/agent.sock",
    SSH_ASKPASS: "/usr/bin/askpass", SSH_ASKPASS_REQUIRE: "force", DISPLAY: ":0", WAYLAND_DISPLAY: "w-0",
    ASAP_ROUTER_KEY: "secret", SSH_CONNECTION: "x", GIT_SSH_COMMAND: "evil", LD_PRELOAD: "/evil.so",
  };
  assert.deepEqual(sshEnv(parent), { PATH: "/usr/bin", HOME: "/home/u", LANG: "C.UTF-8", TMPDIR: "/t", SSH_AUTH_SOCK: "/run/agent.sock" });
  assert.deepEqual(Object.keys(sshEnv({ PATH: "/usr/bin" })), ["PATH"], "no agent socket is no key at all, not an empty one");
});

test("MS12: each probed ssh failure maps to one fixed state", async () => {
  const { classifyStderr } = await load();
  const expected = {
    "key-changed": "key-changed", "unknown-type": "key-changed", "no-type": "key-changed",
    "needs-key": "needs-key", "needs-key-pw": "needs-key", "no-sftp": "no-sftp", refused: "offline", timeout: "offline",
  };
  for (const [name, state] of Object.entries(expected)) assert.equal(classifyStderr(STDERR[name]), state, name);
  assert.equal(classifyStderr(""), "offline");
});

test("MS12/MS50: stderr keeps its first and last 4 KiB, so a server cannot grow the parent's memory nor hide the last line", async () => {
  const { collectStderr, STDERR_CAP } = await load();
  const { PassThrough } = require("node:stream");
  const stream = new PassThrough();
  const collected = collectStderr(stream);
  stream.write("first line\n");
  for (let i = 0; i < 100; i += 1) stream.write("x".repeat(1024));
  stream.write("\nlast line\n");
  stream.end();
  await flush();
  assert.equal(STDERR_CAP, 8192);
  const text = collected.text();
  assert.ok(text.startsWith("first line\nxxx"));
  assert.ok(text.endsWith("xxx\nlast line\n"));
  assert.equal(text.length, STDERR_CAP + 1, "4 KiB head, a line break where the middle was dropped, 4 KiB tail");
});

test("MS50: stderr under the cap is kept whole and unchanged", async () => {
  const { collectStderr, STDERR_CAP } = await load();
  const { PassThrough } = require("node:stream");
  const stream = new PassThrough();
  const collected = collectStderr(stream);
  const whole = "y".repeat(STDERR_CAP - 1) + "\n";
  for (let at = 0; at < whole.length; at += 1000) stream.write(whole.slice(at, at + 1000));
  stream.end();
  await flush();
  assert.equal(collected.text(), whole);
});

async function attemptWith(script) {
  const { startAttempt } = await load();
  const fake = createFakeSpawn(script);
  const lost = [];
  const handle = startAttempt({ spawn: fake.spawn, command: "/usr/bin/ssh", args: ["-s", "x"], env: { PATH: "/usr/bin" }, onLost: (s) => lost.push(s) });
  return { handle, fake, lost };
}

test("MS12 LEAK: a key-changed dial yields only the word key-changed", async () => {
  const { handle } = await attemptWith(failWith(STDERR["key-changed"]));
  const outcome = await handle.outcome;
  assert.deepEqual(outcome, { state: "key-changed" });
  assert.doesNotMatch(JSON.stringify(outcome), LEAK);
});

test("an attempt is ready on VERSION, spawned with the given argv and env, and a lost child is classified", async () => {
  const { handle, fake, lost } = await attemptWith(serveSftp());
  assert.deepEqual(await handle.outcome, { ready: true });
  assert.equal(await handle.client.realpath("."), "/r");
  const [call] = fake.calls;
  assert.deepEqual([call.command, call.args, call.options.env], ["/usr/bin/ssh", ["-s", "x"], { PATH: "/usr/bin" }]);
  assert.equal(call.options.shell, undefined);
  call.child.stderr.write(STDERR.timeout);
  call.child.exit(255);
  await flush();
  assert.deepEqual(lost, ["offline"]);
});

test("MS3 through the attempt: a shell banner before VERSION is no-sftp and the child is killed", async () => {
  const { handle, fake } = await attemptWith((child) => setImmediate(() => child.stdout.write("Welcome to my shell!\r\n$ ")));
  assert.deepEqual(await handle.outcome, { state: "no-sftp" });
  assert.deepEqual(fake.children()[0].signals, ["SIGKILL"]);
});

test("MS1 through the attempt: a malformed frame after VERSION kills the child and reports it lost", async () => {
  const { packet } = require("./support/fake-sftp-server.js");
  const { handle, fake, lost } = await attemptWith(serveSftp({ realpath: (req, send) => send(packet(99, Buffer.alloc(8))) }));
  await handle.outcome;
  await assert.rejects(handle.client.realpath("."), (error) => error.wireCode === "Interrupted");
  await flush();
  assert.deepEqual(fake.children()[0].signals, ["SIGKILL"]);
  assert.deepEqual(lost, ["offline"]);
});

test("a missing ssh binary is no-ssh", async () => {
  const { startAttempt } = await load();
  const handle = startAttempt({ spawn: require("node:child_process").spawn, command: "/nonexistent/asap/ssh", args: [], env: {} });
  assert.deepEqual(await handle.outcome, { state: "no-ssh" });
});

test("MS10: quit closes stdin first, then SIGTERM at 1 s and SIGKILL at 2 s", async () => {
  const { stopChild } = await load();
  const clock = createFakeClock();
  const fake = createFakeSpawn(stall());
  const child = fake.spawn("ssh", [], {});
  child.kill = (signal) => { child.signals.push(signal); if (signal === "SIGKILL") child.exit(null, signal); };
  let stdinEnded = false;
  child.stdin.on("finish", () => { stdinEnded = true; });
  const stopped = stopChild(child, clock);
  await clock.advance(999);
  assert.equal(stdinEnded, true);
  assert.deepEqual(child.signals, []);
  await clock.advance(1);
  assert.deepEqual(child.signals, ["SIGTERM"]);
  await clock.advance(1000);
  assert.deepEqual(child.signals, ["SIGTERM", "SIGKILL"]);
  await stopped;
  assert.equal(clock.pending(), 0);
});

test("MS10: a child that closes on stdin EOF is never signalled", async () => {
  const { stopChild } = await load();
  const clock = createFakeClock();
  const fake = createFakeSpawn(serveSftp());
  const child = fake.spawn("ssh", [], {});
  await stopChild(child, clock);
  assert.deepEqual(child.signals, []);
  assert.equal(clock.pending(), 0);
});
