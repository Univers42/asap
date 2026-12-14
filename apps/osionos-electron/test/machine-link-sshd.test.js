"use strict";
// The machine link against real OpenSSH and a private loopback sshd (never the system one, never
// the real ~/.ssh), on real timers: these are the done-whens measured in wall-clock seconds.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const net = require("node:net");
const os = require("node:os");
const path = require("node:path");
const { spawn } = require("node:child_process");
const { startSshd, sshdSkipReason } = require("./support/sshd-fixture.js");
const { defer } = require("./support/defer.js");
const { disconnectServer, cuttingProxy } = require("./support/ssh-wire-fakes.js");

const load = () => import("../native/machineLink.mjs");
const SKIP = { skip: sshdSkipReason() ?? false, timeout: 30_000 };
const USER = os.userInfo().username;
const route = (id, host) => ({ id, name: `Route ${id}`, host });
// The fixture's own agent-free config is the only identity; the parent's agent socket is dropped.
const CHILD_ENV = { PATH: process.env.PATH, HOME: process.env.HOME };
const LEAK = /SHA256|known_hosts|asap-|127\.0\.0\.|Permission|IDENTIFICATION|subsystem|channel|ssh:|offer|rsa-sha2|negotiate/i;

function scratch(t, name = "data") {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "asap-link-sshd-"));
  defer(t, () => fs.rmSync(base, { recursive: true, force: true }));
  return path.join(base, name);
}

async function fixture(t, options) {
  const sshd = await startSshd(options);
  defer(t, () => sshd.stop());
  return sshd;
}

const machineFor = ({ port, hostKey, routes }) => ({ id: "m1", ssh: { user: USER, port, routes, hostKeys: [hostKey] } });

async function openLink(t, { machine, dataDir = scratch(t), sshd }) {
  const { createMachineLink } = await load();
  const link = createMachineLink({ machine, dataDir, env: CHILD_ENV, extraArgs: sshd?.identityArgs ?? [] });
  defer(t, () => link.stop());
  return { link, dataDir };
}

function settled(link, ms = 9000) {
  return new Promise((resolve, reject) => {
    const done = (status) => { if (status.state !== "connecting") { clearTimeout(timer); off(); resolve(status); } };
    const timer = setTimeout(() => { off(); reject(new Error(`still ${link.state().state} after ${ms} ms`)); }, ms);
    const off = link.onState(done);
    done(link.state());
  });
}

// A listener that sends a banner and then nothing: a server wedged before key exchange.
async function stalledListener(t) {
  const sockets = new Set();
  const server = net.createServer((socket) => { sockets.add(socket); socket.write("SSH-2.0-x\r\n"); });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  defer(t, () => { for (const socket of sockets) socket.destroy(); server.close(); });
  return server.address().port;
}

test("MS6/MS18: a data folder with a space dials, and the pin file holds only this machine's alias", SKIP, async (t) => {
  const sshd = await fixture(t);
  const machine = machineFor({ port: sshd.port, hostKey: sshd.hostKeyLine, routes: [route("r1", "127.0.0.1")] });
  const { link, dataDir } = await openLink(t, { machine, sshd, dataDir: scratch(t, "data dir") });
  assert.deepEqual(await settled(link), { state: "ready", route: "Route r1" });
  assert.equal(await link.run((client) => client.realpath(sshd.dir)), sshd.dir);
  const pins = path.join(dataDir, "machines", "m1.known_hosts");
  assert.equal(fs.statSync(pins).mode & 0o777, 0o600);
  assert.equal(fs.statSync(path.dirname(pins)).mode & 0o777, 0o700);
  assert.deepEqual(fs.readFileSync(pins, "utf8").trim().split("\n"), [`asap-m1 ${sshd.hostKeyLine}`]);
});

// MS54: ssh runs at LogLevel INFO, so both refusals print their fingerprint or offer, paths and
// address; the link must surface the state word alone. The RSA-only server pins as no-type.
const LEAKY_REFUSALS = [["a changed host key", {}], ["a host key of another type", { hostKeyType: "rsa" }]];
for (const [name, options] of LEAKY_REFUSALS) test(`MS12/MS54 LEAK: ${name} at INFO surfaces as the word key-changed and nothing else`, SKIP, async (t) => {
  const sshd = await fixture(t, options);
  const machine = machineFor({ port: sshd.port, hostKey: sshd.wrongHostKeyLine, routes: [route("r1", "127.0.0.1")] });
  const { link } = await openLink(t, { machine, sshd });
  const seen = [];
  link.onState((status) => seen.push(status));
  assert.deepEqual(await settled(link), { state: "key-changed", route: null });
  const error = await link.client().catch((e) => e);
  const surfaced = JSON.stringify([seen, link.state(), error.message, error.wireCode, Object.keys(link)]);
  assert.doesNotMatch(surfaced, LEAK);
});

for (const [name, options, state] of [["needs-key", { authorize: false }, "needs-key"], ["no-sftp", { sftp: false }, "no-sftp"]]) {
  test(`MS12: real ssh refusing as ${name} is the state ${state}`, SKIP, async (t) => {
    const sshd = await fixture(t, options);
    const machine = machineFor({ port: sshd.port, hostKey: sshd.hostKeyLine, routes: [route("r1", "127.0.0.1")] });
    const { link } = await openLink(t, { machine, sshd });
    assert.deepEqual(await settled(link), { state, route: null });
  });
}

// MS52 (the magistrate's inject.mjs): an unpinned server's pre-kex disconnect reason is the only
// text it can put into ssh's stderr. Read as a refusal, it skipped the route for 10 min and nudged
// the owner to forget and re-pin, which is a MITM's opening.
const FORGED_REASONS = {
  "a single-line host key refusal": "Host key verification failed.",
  "a CRLF reason ending in a denial": `x\r\n${USER}@127.0.0.1: Permission denied (publickey).`,
};
for (const [name, reason] of Object.entries(FORGED_REASONS)) {
  test(`MS52: a forged disconnect reason, ${name}, is offline with no re-pin nudge`, SKIP, async (t) => {
    const sshd = await fixture(t);
    const forger = await disconnectServer(reason);
    defer(t, () => forger.close());
    const machine = machineFor({ port: forger.port, hostKey: sshd.hostKeyLine, routes: [route("r1", "127.0.0.1")] });
    const { link } = await openLink(t, { machine, sshd });
    const seen = [];
    link.onState((status) => seen.push(status));
    assert.deepEqual(await settled(link), { state: "offline", route: null });
    assert.deepEqual(link.state(), { state: "offline", route: null }, "no notes: the route is not skipped as another machine");
    assert.ok(seen.every((status) => !status.notes), JSON.stringify(seen));
  });
}

// MS53: a connection cut by the network, closed or reset, is offline: ssh says so in a line that
// matches no refusal, and the link retries.
for (const [name, cut] of [["closed after the server's version", { serverBytes: 40 }], ["reset mid key exchange", { clientBytes: 600, mode: "reset" }]]) {
  test(`MS53: a connection ${name} is offline`, SKIP, async (t) => {
    const sshd = await fixture(t);
    const proxy = await cuttingProxy(sshd.port, cut);
    defer(t, () => proxy.close());
    const machine = machineFor({ port: proxy.port, hostKey: sshd.hostKeyLine, routes: [route("r1", "127.0.0.1")] });
    const { link } = await openLink(t, { machine, sshd });
    assert.deepEqual(await settled(link), { state: "offline", route: null });
  });
}

// MS53: a banner comes after key exchange, so only the pinned key's holder can forge lines with it;
// ssh's own verdict is printed after it and is the one the link reads.
const FORGED_BANNERS = [
  ["a key refusal, then the key is not authorized", { authorize: false, banner: "Host key verification failed.\n" }, "needs-key"],
  ["a denial, then the sign-in works and sftp is off", { sftp: false, banner: `${USER}@127.0.0.1: Permission denied (publickey).\n` }, "no-sftp"],
];
for (const [name, options, state] of FORGED_BANNERS) {
  test(`MS53: the pinned server's banner forges ${name}: ${state}`, SKIP, async (t) => {
    const sshd = await fixture(t, options);
    const machine = machineFor({ port: sshd.port, hostKey: sshd.hostKeyLine, routes: [route("r1", "127.0.0.1")] });
    const { link } = await openLink(t, { machine, sshd });
    assert.deepEqual(await settled(link), { state, route: null });
  });
}

// MS50: a pre-auth banner of 20 KiB used to push the denial past the head-only 8 KiB cap.
test("MS50: a denial printed after a 20 KiB server banner is still needs-key", SKIP, async (t) => {
  const sshd = await fixture(t, { authorize: false, banner: `${"b".repeat(79)}\n`.repeat(256) });
  const machine = machineFor({ port: sshd.port, hostKey: sshd.hostKeyLine, routes: [route("r1", "127.0.0.1")] });
  const { link } = await openLink(t, { machine, sshd });
  assert.deepEqual(await settled(link), { state: "needs-key", route: null });
});

test("MS7: a dead first route lets the second win, and the link names the second", SKIP, async (t) => {
  const sshd = await fixture(t);
  const routes = [route("r1", "127.0.0.2"), route("r2", "127.0.0.1")];
  const { link } = await openLink(t, { machine: machineFor({ port: sshd.port, hostKey: sshd.hostKeyLine, routes }), sshd });
  assert.deepEqual(await settled(link), { state: "ready", route: "Route r2" });
});

test("MS7: a server that sends its banner and stalls is offline within 9 s", SKIP, async (t) => {
  const port = await stalledListener(t);
  const sshd = await fixture(t);
  const started = Date.now();
  const { link } = await openLink(t, { machine: machineFor({ port, hostKey: sshd.hostKeyLine, routes: [route("r1", "127.0.0.1")] }) });
  assert.equal((await settled(link, 9000)).state, "offline");
  assert.ok(Date.now() - started <= 9000, `${Date.now() - started} ms`);
});

test("MS8: with six stalled routes an op answers Interrupted within 5.5 s", SKIP, async (t) => {
  const port = await stalledListener(t);
  const sshd = await fixture(t);
  const routes = ["r1", "r2", "r3", "r4", "r5", "r6"].map((id) => route(id, "127.0.0.1"));
  const started = Date.now();
  const { link } = await openLink(t, { machine: machineFor({ port, hostKey: sshd.hostKeyLine, routes }) });
  const error = await link.run((client) => client.realpath(".")).catch((e) => e);
  const elapsed = Date.now() - started;
  assert.equal(error.wireCode, "Interrupted");
  assert.ok(elapsed <= 5500, `${elapsed} ms`);
});

const isAlive = (pid) => {
  try { process.kill(pid, 0); } catch { return false; }
  try { return !/^\d+ \(.*\) Z/.test(fs.readFileSync(`/proc/${pid}/stat`, "utf8")); } catch { return false; }
};
async function gone(pids, ms) {
  const deadline = Date.now() + ms;
  while (pids.some(isAlive) && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 100));
  return pids.filter(isAlive);
}

// M-P6: the app dies with -9 mid-session (ssh sees EOF and leaves) and mid-handshake (ssh would
// wait on the stalled server forever, so the next launch's reaper clears it from the pid file).
async function killParentAt(t, { phase, port, sshd }) {
  const dataDir = scratch(t);
  const machine = machineFor({ port, hostKey: sshd.hostKeyLine, routes: [route("r1", "127.0.0.1")] });
  const config = JSON.stringify({ machine, dataDir, extraArgs: sshd.identityArgs, env: CHILD_ENV, phase });
  const parent = spawn(process.execPath, [path.join(__dirname, "support", "machine-link-parent.mjs"), config], { stdio: ["ignore", "pipe", "inherit"] });
  defer(t, () => parent.kill("SIGKILL"));
  const line = await new Promise((resolve, reject) => {
    parent.stdout.once("data", (data) => resolve(String(data)));
    parent.once("exit", (code) => reject(new Error(`helper exited ${code}`)));
  });
  const { pids, state } = JSON.parse(line);
  parent.kill("SIGKILL");
  await new Promise((resolve) => parent.once("exit", resolve));
  return { pids, state, dataDir };
}

test("MS10 M-P6: the app killed -9 on a ready link leaves no ssh behind after 5 s", { ...SKIP, skip: SKIP.skip || (process.platform !== "linux" && "reads /proc") }, async (t) => {
  const sshd = await fixture(t);
  const { pids, state } = await killParentAt(t, { phase: "ready", port: sshd.port, sshd });
  assert.equal(state, "ready");
  assert.equal(pids.length, 1);
  assert.deepEqual(await gone(pids, 5000), []);
});

test("MS10 M-P6: the app killed -9 mid-handshake leaves no ssh once the reaper has run", { ...SKIP, skip: SKIP.skip || (process.platform !== "linux" && "reads /proc") }, async (t) => {
  const { reapOrphans } = await import("../native/machinePids.mjs");
  const port = await stalledListener(t);
  const sshd = await fixture(t);
  const { pids, dataDir } = await killParentAt(t, { phase: "spawned", port, sshd });
  assert.equal(pids.length, 1);
  assert.ok(pids.every(isAlive), "the orphan outlived its parent, so the reaper is what clears it");
  assert.deepEqual(await reapOrphans(dataDir), pids);
  assert.deepEqual(await gone(pids, 5000), []);
});
