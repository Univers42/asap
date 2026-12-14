"use strict";
// The machine registry (DESIGN §4.4, ruling machines-ssh MS13, MS17, MS35): one link per stored
// ssh system, created on first use, and the only thing that forgets one.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { createFakeSpawn, serveSftp } = require("./support/fake-ssh-child.js");
const { createFakeClock, flush } = require("./support/fake-clock.js");
const { defer } = require("./support/defer.js");
const { KEY, route, dataDirFor } = require("./support/machine-link-harness.js");

const ID = "0f8e4a52-6f1c-4b8e-9d55-2a7c1e9b3d40";
const sshRecord = (id = ID, routes = [route("r1", "10.0.0.1"), route("r2", "10.0.0.2")]) => ({ id, kind: "ssh", label: "Studio", ssh: { user: "alice", port: 22, routes, hostKeys: [KEY] } });

async function open(t, { records = [sshRecord()], script = serveSftp({}), ...rest } = {}) {
  const { createMachineRegistry } = await import("../native/machineRegistry.mjs");
  const fake = createFakeSpawn(script);
  const clock = createFakeClock();
  const dataDir = dataDirFor(t);
  const systems = { find: (id) => records.find((r) => r.id === id) ?? null };
  const reaped = [];
  const registry = await createMachineRegistry({
    systems, dataDir, reap: async (dir) => { reaped.push([dir, fake.calls.length]); return []; },
    linkOptions: { spawn: fake.spawn, timers: clock, env: { PATH: "/usr/bin" }, sshPath: "/usr/bin/ssh" }, ...rest,
  });
  defer(t, () => registry.stopAll());
  return { registry, fake, clock, dataDir, records, reaped };
}

test("reaps orphans before any link, then makes one link per ssh system on first use", async (t) => {
  const { registry, fake, dataDir, reaped } = await open(t, { records: [sshRecord(), { id: "a1", kind: "address", label: "NAS", address: { host: "nas" } }] });
  assert.deepEqual(reaped, [[dataDir, 0]]);
  assert.equal(fake.calls.length, 0);
  const link = registry.link(ID);
  assert.equal(registry.link(ID), link);
  assert.equal(fake.calls.length, 1);
  assert.equal(registry.link("a1"), null);
  assert.equal(registry.link("missing"), null);
  assert.equal(registry.face("a1"), null);
  assert.equal(registry.connect("missing"), null);
});

test("face answers the state, the route's name and every route name in priority order, never a host", async (t) => {
  const { registry, fake } = await open(t);
  assert.deepEqual(registry.face(ID), { state: "idle", route: null, routes: ["Route r1", "Route r2"] });
  assert.equal(fake.calls.length, 0);
  registry.link(ID);
  assert.deepEqual(registry.face(ID), { state: "connecting", route: null, routes: ["Route r1", "Route r2"] });
  await flush();
  const face = registry.face(ID);
  assert.deepEqual(face, { state: "ready", route: "Route r1", routes: ["Route r1", "Route r2"] });
  assert.doesNotMatch(JSON.stringify(face), /10\.0\.0|alice|AAAA/);
  assert.deepEqual(registry.connect(ID), { state: "ready", route: "Route r1" });
});

test("an invalid record reads unsupported, names no route and dials nothing (MS39)", async (t) => {
  const broken = { id: ID, kind: "ssh", label: "Broken", ssh: { user: "alice", routes: "10.0.0.1", hostKeys: [KEY] } };
  const { registry, fake } = await open(t, { records: [broken] });
  assert.deepEqual(registry.face(ID), { state: "unsupported", route: null, routes: [] });
  assert.equal(fake.calls.length, 0);
});

test("MS44: a record pinning three lines is invalid: unsupported, no route, no ssh child, no re-pin", async (t) => {
  const EC = "ecdsa-sha2-nistp256 AAAAE2VjZHNhLXNoYTItbmlzdHAyNTYAAAAIbmlzdHAyNTYAAABBBA92nLGtTzTh7J41lGyGVXQstAoRIt1Js1Z1awxq5Fizukm84nLoG55palOemzHSXjuuuKyehLTEzxTbeziVjNY=";
  const record = sshRecord();
  record.ssh.hostKeys = [KEY, EC, "ssh-rsa AAAAB3NzaC1yc2EAAAADAQABAAABAQC7"];
  const { registry, fake, dataDir } = await open(t, { records: [record] });
  assert.deepEqual(registry.link(ID).state(), { state: "unsupported", route: null });
  registry.connect(ID);
  await flush();
  assert.equal(fake.calls.length, 0);
  assert.equal(record.ssh.hostKeys.length, 3);
  assert.equal(fs.existsSync(path.join(dataDir, "machines", `${ID}.known_hosts`)), false);
});

test("forget stops the link, removes its known_hosts and pid file, tells every listener, then removes the record (MS17, F4)", async (t) => {
  const { registry, fake, dataDir, records } = await open(t);
  registry.link(ID);
  await flush();
  const pins = path.join(dataDir, "machines", `${ID}.known_hosts`);
  const pids = path.join(dataDir, "machines", `${ID}.pids`);
  assert.equal(fs.existsSync(pins), true);
  const heard = [];
  const failing = registry.onForget(() => { throw new Error("a listener that fails"); });
  registry.onForget((id) => heard.push([id, fs.existsSync(pins), fs.existsSync(pids)]));
  const quiet = registry.onForget(() => heard.push("unsubscribed"));
  quiet();
  const errors = [];
  t.mock.method(console, "error", (...args) => errors.push(args.join(" ")));
  const removeRecord = () => { records.length = 0; };
  await assert.rejects(registry.forget(ID, removeRecord), { status: 500, error: "machine_not_forgotten" });
  assert.deepEqual(heard, [[ID, false, false]]);
  assert.equal(errors.length, 1);
  assert.equal(records.length, 1, "a listener that failed keeps the record, so a retry redoes it");
  failing();
  await registry.forget(ID, removeRecord);
  assert.equal(records.length, 0);
  assert.equal(fake.children().every((child) => child.exitCode !== null || child.signalCode !== null), true);
  assert.deepEqual(fs.readdirSync(path.join(dataDir, "machines")), []);
  assert.equal(registry.link(ID), null);
});

test("forget refuses an id that is not a stored machine's, so no path outside machines/ is touched", async (t) => {
  const { registry, dataDir } = await open(t);
  const outside = path.join(dataDir, "x.known_hosts");
  fs.mkdirSync(path.join(dataDir, "machines"), { recursive: true });
  fs.writeFileSync(outside, "keep");
  await registry.forget("../x");
  assert.equal(fs.readFileSync(outside, "utf8"), "keep");
});

test("resumeAll pings every link and stopAll stops every link, after which none is made (MS13)", async (t) => {
  const made = [];
  const createLink = ({ machine }) => {
    const link = { pings: 0, stops: 0, ping: async () => { link.pings += 1; }, stop: async () => { link.stops += 1; }, state: () => ({ state: "ready", route: null }) };
    made.push([machine.id, link]);
    return link;
  };
  const second = sshRecord("1b2c3d4e-0000-4000-8000-000000000002");
  const { registry } = await open(t, { records: [sshRecord(), second], createLink });
  registry.link(ID);
  registry.link(second.id);
  await registry.resumeAll();
  await registry.stopAll();
  assert.deepEqual(made.map(([id, link]) => [id, link.pings, link.stops]), [[ID, 1, 1], [second.id, 1, 1]]);
  made.length = 0;
  await registry.forget(ID);
  assert.equal(registry.link(ID), null);
  assert.equal(made.length, 0);
});

test("existing answers a link made before and never makes one, so a file op dials nothing (MS20)", async (t) => {
  const { registry, fake } = await open(t);
  assert.equal(registry.existing(ID), null);
  assert.equal(fake.calls.length, 0);
  const link = registry.link(ID);
  assert.equal(registry.existing(ID), link);
  await registry.forget(ID);
  assert.equal(registry.existing(ID), null);
});
