"use strict";
// The machine link on a fake clock and fake ssh children: the waits, deadlines and retries of
// DESIGN §4.4 and ruling MS6–MS13, asserted to the millisecond. Real ssh is machine-link-sshd.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { createFakeSpawn, serveSftp, failWith, stall } = require("./support/fake-ssh-child.js");
const { createFakeClock, flush } = require("./support/fake-clock.js");
const { defer } = require("./support/defer.js");
const { packet, reply } = require("./support/fake-sftp-server.js");

const load = () => import("../native/machineLink.mjs");
const KEY = "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIOwmP2ztn5D3cYz5Vt0dB2lFq1nKk8iFV7b3Qd0Q9Ytm";
const route = (id, host) => ({ id, name: `Route ${id}`, host });
const machine = (routes = [route("r1", "10.0.0.1")]) => ({ id: "m1", ssh: { user: "alice", port: 22, routes, hostKeys: [KEY] } });
const isInterrupted = (error) => error?.wireCode === "Interrupted";
const REFUSED = "ssh: connect to host 10.0.0.1 port 22: Connection refused\r\n";

function dataDirFor(t, name = "data") {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "asap-link-"));
  defer(t, () => fs.rmSync(base, { recursive: true, force: true }));
  return path.join(base, name);
}

async function open(t, { script, routes, env = { PATH: "/usr/bin" }, clock = createFakeClock(), ...rest } = {}) {
  const { createMachineLink } = await load();
  const fake = createFakeSpawn(script ?? serveSftp({}));
  const dataDir = rest.dataDir ?? dataDirFor(t);
  const link = createMachineLink({ machine: machine(routes), dataDir, spawn: fake.spawn, timers: clock, env, sshPath: "/usr/bin/ssh", ...rest });
  defer(t, () => link.stop());
  return { link, clock, fake, dataDir };
}

test("MS11/MS4: the link spawns the ruled argv with the allowlisted env and no shell", async (t) => {
  const parent = { PATH: "/usr/bin", HOME: "/h", SSH_AUTH_SOCK: "/a.sock", SSH_ASKPASS: "/x", SSH_ASKPASS_REQUIRE: "force", DISPLAY: ":0" };
  const { fake, dataDir } = await open(t, { env: parent, extraArgs: ["-F", "/fixture/config"] });
  await flush();
  const { sshArgv, knownHostsPath } = await import("../native/sshArgv.mjs");
  const [call] = fake.calls;
  assert.equal(call.command, "/usr/bin/ssh");
  assert.deepEqual(call.args, ["-F", "/fixture/config", ...sshArgv(machine(), route("r1", "10.0.0.1"), knownHostsPath(dataDir, "m1"))]);
  assert.deepEqual(call.options.env, { PATH: "/usr/bin", HOME: "/h", SSH_AUTH_SOCK: "/a.sock" });
  assert.equal(call.options.shell, undefined);
});

test("a ready link names its route, keeps a pid file while alive, and stop ends stdin first", async (t) => {
  const { link, fake, dataDir, clock } = await open(t);
  const seen = [];
  link.onState((status) => seen.push(status));
  await flush();
  assert.deepEqual(link.state(), { state: "ready", route: "Route r1" });
  assert.deepEqual(seen, [{ state: "ready", route: "Route r1" }]);
  const pids = path.join(dataDir, "machines", "m1.pids");
  assert.equal(fs.readFileSync(pids, "utf8"), `${fake.calls[0].child.pid}\n`);
  assert.equal(await link.run((client) => client.realpath(".")), "/r");
  await link.stop();
  await flush();
  assert.equal(fake.calls[0].child.exitCode, 0, "EOF on stdin closed it, no signal needed");
  assert.deepEqual(fake.calls[0].child.signals, []);
  assert.equal(fs.existsSync(pids), false);
  await clock.advance(60_000);
  assert.equal(fake.calls.length, 1, "a stopped link never dials again");
  await assert.rejects(link.client(), isInterrupted);
});

test("MS10: stop mid-sweep resolves only once every dialling child has closed and the pid file is gone", async (t) => {
  const routes = [route("r1", "10.0.0.1"), route("r2", "10.0.0.2"), route("r3", "10.0.0.3")];
  const { link, fake, dataDir, clock } = await open(t, { script: stall(), routes });
  await clock.advance(1000);
  assert.equal(fake.calls.length, 3);
  await link.stop();
  assert.ok(fake.calls.every(({ child }) => child.signals.includes("SIGKILL")));
  assert.equal(fs.existsSync(path.join(dataDir, "machines", "m1.pids")), false, "no close lands after stop");
});

test("MS8: an op on a link still sweeping waits 5 s, then answers Interrupted", async (t) => {
  const { link, clock } = await open(t, { script: stall() });
  let settled = null;
  link.client().then(() => { settled = "ok"; }, (error) => { settled = error; });
  await clock.advance(4999);
  assert.equal(settled, null);
  await clock.advance(1);
  assert.ok(isInterrupted(settled));
});

test("key-changed is final: ops answer at once, no retry, connect() does nothing", async (t) => {
  const { link, clock, fake } = await open(t, { script: failWith("Host key verification failed.\r\n") });
  await flush();
  assert.deepEqual(link.state(), { state: "key-changed", route: null });
  await assert.rejects(link.client(), isInterrupted);
  link.connect();
  await clock.advance(120_000);
  assert.equal(fake.calls.length, 1);
});

test("needs-key waits for connect(): a login that failed is not repeated on its own", async (t) => {
  const { link, clock, fake } = await open(t, { script: failWith("u@h: Permission denied (publickey).\r\n") });
  await clock.advance(120_000);
  assert.equal(link.state().state, "needs-key");
  assert.equal(fake.calls.length, 1);
  link.connect();
  await flush();
  assert.equal(fake.calls.length, 2);
});

test("offline retries back off 1, 2, 4 … 30 s", async (t) => {
  const times = [];
  const clock = createFakeClock();
  const { link } = await open(t, { clock, script: (child) => { times.push(clock.now()); failWith(REFUSED)(child); } });
  await clock.advance(100_000);
  assert.deepEqual(times, [0, 1000, 3000, 7000, 15000, 31000, 61000, 91000]);
  assert.equal(link.state().state, "offline");
});

test("MS16: twenty rapid connect() calls start one sweep, and the next waits out 10 s", async (t) => {
  const { link, clock, fake } = await open(t, { script: failWith(REFUSED) });
  await flush();
  for (let i = 0; i < 20; i += 1) link.connect();
  await flush();
  assert.equal(fake.calls.length, 2, "the first sweep and one reset");
  await clock.advance(500);
  for (let i = 0; i < 20; i += 1) link.connect();
  await flush();
  assert.equal(fake.calls.length, 2, "inside 10 s connect() is a no-op");
});

test("MS9: two ops at once; one past 10 s kills the child and a new sweep starts", async (t) => {
  const { link, clock, fake } = await open(t);
  await flush();
  let started = 0;
  const hang = () => { started += 1; return new Promise(() => {}); };
  const results = [link.run(hang), link.run(hang), link.run((client) => client.realpath("."))].map((p) => p.then((v) => v, (e) => e));
  await flush();
  assert.equal(started, 2);
  await clock.advance(9999);
  assert.deepEqual(fake.calls[0].child.signals, []);
  await clock.advance(1);
  assert.deepEqual(fake.calls[0].child.signals, ["SIGKILL"]);
  const [first, second, third] = await Promise.all(results);
  assert.ok(isInterrupted(first) && isInterrupted(second));
  assert.equal(third, "/r", "the queued op ran on the replacement link");
  assert.equal(fake.calls.length, 2);
  assert.equal(link.state().state, "ready");
});

test("MS13: a resume ping whose REALPATH hangs 3 s kills the child and sweeps", async (t) => {
  let hang = false;
  const { link, clock, fake } = await open(t, { script: serveSftp({ realpath: (req, send) => { if (!hang) send(reply.name(req.id, [{ name: "/r", kind: "dir" }])); } }) });
  await flush();
  assert.deepEqual(await link.ping(), { state: "ready", route: "Route r1" });
  assert.deepEqual(fake.calls[0].child.signals, [], "a live session survives the ping");
  hang = true;
  const ping = link.ping();
  await clock.advance(2999);
  assert.deepEqual(fake.calls[0].child.signals, []);
  hang = false;
  await clock.advance(1);
  assert.deepEqual(fake.calls[0].child.signals, ["SIGKILL"]);
  await ping;
  await flush();
  assert.equal(fake.calls.length, 2);
  assert.equal(link.state().state, "ready");
});

test("MS1: a malformed frame from a ready server kills the child and the link goes offline", async (t) => {
  const { link, fake } = await open(t, { script: serveSftp({ realpath: (req, send) => send(packet(99, Buffer.alloc(8))) }) });
  await flush();
  await assert.rejects(link.run((client) => client.realpath(".")), isInterrupted);
  await flush();
  assert.deepEqual(fake.calls[0].child.signals, ["SIGKILL"]);
  assert.equal(link.state().state, "offline", "dropped right after ready: back off, do not spin");
});

test("MS6: a data folder ssh cannot be given safely, or a refused record, dials nothing", async (t) => {
  for (const name of ["50%", "a${HOME}", 'say"hi']) {
    const { link, fake } = await open(t, { dataDir: dataDirFor(t, name) });
    await flush();
    assert.deepEqual(link.state(), { state: "unsupported", route: null }, name);
    assert.equal(fake.calls.length, 0, name);
    await assert.rejects(link.client(), isInterrupted);
  }
  const { link, fake } = await open(t, { routes: [route("r1", "-oProxyCommand=x")] });
  await flush();
  assert.equal(link.state().state, "unsupported");
  assert.equal(fake.calls.length, 0);
});

test("no ssh on the machine is a state, not a crash", async (t) => {
  const { link, fake } = await open(t, { sshPath: null });
  await flush();
  assert.equal(link.state().state, "no-ssh");
  assert.equal(fake.calls.length, 0);
});

test("a link lost after 10 s of service sweeps again at once", async (t) => {
  const { link, clock, fake } = await open(t);
  await flush();
  await clock.advance(10_000);
  const states = [];
  link.onState((status) => states.push(status.state));
  fake.calls[0].child.exit(255);
  await flush();
  assert.deepEqual(states, ["connecting", "ready"]);
  assert.equal(fake.calls.length, 2);
});
