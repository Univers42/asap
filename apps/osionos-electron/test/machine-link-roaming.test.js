"use strict";
// The link under machines-ssh Amendment 1: a mismatched route fails alone (MS31–MS33), one sweep
// at a time (MS37), logins that failed wait for connect() (MS38), a bounded stop (MS40) and the
// second deadline miss backing off (MS41). Fake clock and fake ssh children, except one real
// process for MS40.
const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const { serveSftp, failWith, stall, byHost } = require("./support/fake-ssh-child.js");
const { createFakeClock, flush } = require("./support/fake-clock.js");
const { KEY, route, isInterrupted, REFUSED, MISMATCH, DENIED, dataDirFor, open } = require("./support/machine-link-harness.js");

const ROUTES = [route("r1", "10.0.0.1"), route("r2", "10.0.0.2")];
const hosts = (fake) => fake.calls.map((call) => call.args[call.args.length - 2]);
const NOTE_R1 = [{ route: "Route r1", note: "not-this-machine" }];
const sha = (file) => crypto.createHash("sha256").update(fs.readFileSync(file)).digest("hex");

function seen(link) {
  const states = [];
  link.onState(({ state }) => states.push(state));
  return states;
}

test("MS31: r1 answering with another key fails alone and r2 carries the link; key-changed is never published", async (t) => {
  const { link, clock } = await open(t, { routes: ROUTES, script: byHost({ "10.0.0.1": failWith(MISMATCH), "10.0.0.2": serveSftp({}) }) });
  const states = seen(link);
  await clock.advance(500);
  assert.deepEqual(link.state(), { state: "ready", route: "Route r2", notes: NOTE_R1 });
  assert.equal(states.includes("key-changed"), false);
});

test("MS31: r1 mismatch and r2 refusing the login is needs-key, which proves the pin verified", async (t) => {
  const { link, clock } = await open(t, { routes: ROUTES, script: byHost({ "10.0.0.1": failWith(MISMATCH), "10.0.0.2": failWith(DENIED) }) });
  const states = seen(link);
  await clock.advance(500);
  assert.equal(link.state().state, "needs-key");
  assert.equal(states.includes("key-changed"), false);
});

test("MS32: every route mismatching is key-changed, ops refused with no dial, and connect() recovers on the unchanged pin", async (t) => {
  const scripts = { "10.0.0.1": failWith(MISMATCH), "10.0.0.2": failWith(MISMATCH) };
  const { link, clock, fake, dataDir, record } = await open(t, { routes: ROUTES, script: byHost(scripts) });
  await clock.advance(500);
  assert.equal(link.state().state, "key-changed");
  const pins = path.join(dataDir, "machines", "m1.known_hosts");
  const before = { pins: sha(pins), record: JSON.stringify(record) };
  const dialed = fake.calls.length;
  await assert.rejects(link.client(), isInterrupted);
  assert.equal(fake.calls.length, dialed, "an op never dials");
  scripts["10.0.0.2"] = serveSftp({});
  link.connect();
  await clock.advance(500);
  assert.deepEqual(link.state(), { state: "ready", route: "Route r2", notes: NOTE_R1 });
  assert.deepEqual({ pins: sha(pins), record: JSON.stringify(record) }, before);
});

test("MS32: key-changed is retried like offline", async (t) => {
  const { link, clock, fake } = await open(t, { script: failWith(MISMATCH) });
  await flush();
  assert.deepEqual(link.state(), { state: "key-changed", route: null, notes: [{ route: "Route r1", note: "not-this-machine" }] });
  await clock.advance(700_000);
  assert.ok(fake.calls.length >= 2, "the route is dialled again once its skip ends");
});

test("MS33: a mismatched route is skipped by the backoff sweeps for 10 min, and a resume lifts the skip", async (t) => {
  const { link, clock, fake } = await open(t, { routes: ROUTES, script: byHost({ "10.0.0.1": failWith(MISMATCH), "10.0.0.2": failWith(REFUSED) }) });
  await clock.advance(500);
  assert.deepEqual(link.state(), { state: "key-changed", route: null, notes: NOTE_R1 });
  assert.deepEqual(hosts(fake), ["10.0.0.1", "10.0.0.2"]);
  await clock.advance(1000);
  assert.deepEqual(hosts(fake).slice(2), ["10.0.0.2"], "the backoff sweep dials r2 only");
  assert.equal(link.state().state, "key-changed", "r1 is still known not to be this machine");
  await clock.advance(120_000);
  assert.equal(hosts(fake).includes("10.0.0.1", 2), false, "no r1 dial inside 10 min");
  const before = fake.calls.length;
  await link.ping();
  await flush();
  assert.equal(hosts(fake)[before], "10.0.0.1", "resume dials r1 again");
});

test("MS33: every route skipped means no dial at all and the state stays key-changed", async (t) => {
  const { link, clock, fake } = await open(t, { script: failWith(MISMATCH) });
  await flush();
  await clock.advance(300_000);
  assert.equal(fake.calls.length, 1);
  assert.equal(link.state().state, "key-changed");
});

test("MS37: resume and connect() during a sweep spawn nothing new", async (t) => {
  const { link, fake } = await open(t, { script: stall() });
  await flush();
  assert.equal(fake.calls.length, 1);
  await link.ping();
  link.connect();
  await flush();
  assert.equal(fake.calls.length, 1);
});

for (const [state, stderr] of [["needs-key", DENIED], ["no-sftp", "subsystem request failed on channel 0\r\n"]]) {
  test(`MS38: ${state} dials again only on connect(), never on time or resume`, async (t) => {
    const { link, clock, fake } = await open(t, { script: failWith(stderr) });
    await flush();
    assert.equal(link.state().state, state);
    await clock.advance(120_000);
    await link.ping();
    await flush();
    assert.equal(fake.calls.length, 1);
    link.connect();
    await flush();
    assert.equal(fake.calls.length, 2);
  });
}

test("MS40: a child whose stderr a grandchild keeps open still stops within 5 s and leaves no pid file", { timeout: 15_000 }, async (t) => {
  const { link, clock, fake, dataDir } = await open(t, { script: (child, index, args) => { child.holdsStderr = true; serveSftp({})(child, index, args); } });
  await flush();
  assert.equal(link.state().state, "ready");
  let done = false;
  const stopped = link.stop().then(() => { done = true; });
  await clock.advance(5000);
  assert.equal(done, true, "stop() resolved by 5 s of fake time");
  await stopped;
  assert.equal(fake.calls[0].child.exitCode, 0);
  assert.equal(fs.existsSync(path.join(dataDir, "machines", "m1.pids")), false);
});

test("MS40: a child that never exits, even on SIGKILL, holds stop() 5 s at most", { timeout: 15_000 }, async (t) => {
  const { link, clock } = await open(t, { script: (child) => { serveSftp({})(child); child.kill = (signal) => { child.signals.push(signal); return true; }; child.stdin.removeAllListeners("end"); } });
  await flush();
  let done = false;
  link.stop().then(() => { done = true; });
  await clock.advance(4999);
  assert.equal(done, false);
  await clock.advance(1);
  assert.equal(done, true);
});

test("MS40: a real ssh stand-in whose grandchild holds stderr open is stopped in under 5 s", { timeout: 15_000 }, async (t) => {
  const { spawn } = require("node:child_process");
  const dataDir = dataDirFor(t);
  const grandchildPid = path.join(path.dirname(dataDir), "grandchild.pid");
  const holder = path.join(__dirname, "support", "stderr-holder.js");
  const realSpawn = (command, args, options) => spawn(process.execPath, [holder, grandchildPid], options);
  t.after(() => {
    const pid = Number(fs.existsSync(grandchildPid) && fs.readFileSync(grandchildPid, "utf8"));
    if (pid > 0) try { process.kill(pid, "SIGKILL"); } catch { /* already gone */ }
  });
  const { createMachineLink } = await import("../native/machineLink.mjs");
  const link = createMachineLink({ machine: { id: "m1", ssh: { user: "alice", port: 22, routes: [ROUTES[0]], hostKeys: [KEY] } }, dataDir, spawn: realSpawn, env: { PATH: "/usr/bin" }, sshPath: "/usr/bin/ssh" });
  for (let i = 0; i < 200 && !fs.existsSync(grandchildPid); i += 1) await new Promise((resolve) => setTimeout(resolve, 10));
  assert.ok(fs.existsSync(grandchildPid), "the grandchild started");
  const started = Date.now();
  await link.stop();
  assert.ok(Date.now() - started < 5000, `stop() took ${Date.now() - started} ms`);
  assert.equal(fs.existsSync(path.join(dataDir, "machines", "m1.pids")), false);
});

test("MS41: two hung ops in a row give one immediate sweep, then one through backoff", async (t) => {
  const clock = createFakeClock();
  const dialedAt = [];
  const script = (child, index, args) => { dialedAt.push(clock.now()); serveSftp({})(child, index, args); };
  const { link } = await open(t, { script, clock });
  await flush();
  const hung = () => link.run(() => new Promise(() => {})).catch((error) => error);
  const first = hung();
  await clock.advance(10_000);
  assert.ok(isInterrupted(await first));
  assert.deepEqual(dialedAt, [0, 10_000], "the first miss sweeps at once");
  const second = hung();
  await clock.advance(10_000);
  assert.ok(isInterrupted(await second));
  assert.deepEqual(dialedAt, [0, 10_000], "the second miss within 60 s does not sweep at once");
  await clock.advance(1000);
  assert.deepEqual(dialedAt, [0, 10_000, 21_000]);
  assert.equal(link.state().state, "ready");
});

test("MS41: a miss more than 60 s after the last miss sweep sweeps at once again", async (t) => {
  const clock = createFakeClock();
  const dialedAt = [];
  const script = (child, index, args) => { dialedAt.push(clock.now()); serveSftp({})(child, index, args); };
  const { link } = await open(t, { script, clock });
  await flush();
  const hung = () => link.run(() => new Promise(() => {})).catch((error) => error);
  hung();
  await clock.advance(10_000);
  await clock.advance(61_000);
  hung();
  await clock.advance(10_000);
  assert.deepEqual(dialedAt, [0, 10_000, 81_000], "a miss at 81 s is 71 s after the 10 s sweep");
});
