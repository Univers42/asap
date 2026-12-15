"use strict";
// The page's side of machines (DESIGN §4, ruling machines-ssh MS14–MS17, MS35): every answer of
// /api/systems for a kind "ssh" system, read through the real route table. No body may carry a
// host, a user, a key, a fingerprint, a path or anything ssh wrote (MS16).
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const { defer } = require("./support/defer.js");
const { createDatabases } = require("../desktop-databases");
const { createSystems } = require("../desktop-systems");
const { createFakeSpawn, serveSftp, failWith, byHost } = require("./support/fake-ssh-child.js");
const { createFakeClock, flush } = require("./support/fake-clock.js");
const { REFUSED, MISMATCH, DENIED } = require("./support/machine-link-harness.js");

const ED = "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIDZUu+S7r1cAf+020w26EUpKY+8txxQ/Kz35q5zdtX56";
const EC = "ecdsa-sha2-nistp256 AAAAE2VjZHNhLXNoYTItbmlzdHAyNTYAAAAIbmlzdHAyNTYAAABBBA92nLGtTzTh7J41lGyGVXQstAoRIt1Js1Z1awxq5Fizukm84nLoG55palOemzHSXjuuuKyehLTEzxTbeziVjNY=";
const keychain = {
  isEncryptionAvailable: () => true,
  getSelectedStorageBackend: () => "gnome_libsecret",
  encryptString: (t) => Buffer.from(`enc(${t})`),
  decryptString: (b) => b.toString().replace(/^enc\((.*)\)$/s, "$1"),
};
const session = { verify: (h) => h === "Bearer t" };
// Every host, user, key and path the rig holds, the fingerprint prefix, ssh's own words, and the
// keys that would carry one.
const LEAK = /10\.0\.0|nas\.local|alice|AAAA|SHA256|known_hosts|\/|denied|Host key verification|"host"|"user"|"hostKeys"/i;
const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;
const yes = async () => true;
const no = async () => false;
const answered = (...lines) => async ({ routes }) => routes.map(({ name }) => ({ name, result: "keys", keys: lines }));
const office = { kind: "ssh", label: "Studio", user: "alice", routes: [{ name: "Office", host: "10.0.0.5" }, { name: "VPN", host: "nas.local" }] };

const native = (name) => import(pathToFileURL(path.join(__dirname, "..", "native", name)).href);

// `dir` reopens another rig's data folder: the next launch over the same stored machines.
async function rig(t, machine = {}, script = serveSftp({}), dir = null) {
  if (!dir) {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "local-machines-"));
    defer(t, () => fs.rmSync(dir, { recursive: true, force: true }));
  }
  const [{ createLocalApi }, { createMachineRegistry }] = await Promise.all([native("localApi.mjs"), native("machineRegistry.mjs")]);
  const databases = createDatabases({ file: path.join(dir, "mounts.json"), safeStorage: null, router: () => ({}), confirm: no });
  const systems = createSystems({ file: path.join(dir, "systems.json"), safeStorage: keychain, confirm: yes, machine: { localUser: () => "alice", confirmRoutes: yes, confirmKey: yes, scanKeys: answered(ED), ...machine } });
  const fake = createFakeSpawn(script);
  const clock = createFakeClock();
  const linkOptions = { spawn: fake.spawn, timers: clock, env: { PATH: "/usr/bin" }, sshPath: "/usr/bin/ssh" };
  const machines = await createMachineRegistry({ systems, dataDir: dir, reap: async () => [], linkOptions });
  defer(t, () => machines.stopAll());
  // The rig speaks as a platform that has machines on any runner; MS27's win32 refusal is its own test.
  const api = createLocalApi({ session, registry: { stores: () => [] }, databases, serve: async () => new Response("{}"), systems, machines, platform: "linux" });
  const call = async (method, p, body) => {
    const res = await api(new Request(`app://osionos${p}`, { method, headers: { authorization: "Bearer t", "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) }));
    const text = await res.text();
    // Random ids are blanked first: LEAK is case-insensitive, so an id such as "…caaaa1" read as "AAAA" (a key).
    assert.doesNotMatch(text.replace(UUID, "<id>"), LEAK, `${method} ${p} leaked a host, user, key or path: ${text}`);
    return { status: res.status, body: JSON.parse(text) };
  };
  return { api, call, dir, systems, machines, fake, clock };
}

// A files frame's hello{machine}, through the real fs API and the real machines dispatcher (MS49).
async function helloFrom(registry, systems, machine) {
  const [{ createFsApi }, { createFsSessions }, { createMachineFs }] = await Promise.all([native("hostFsApi.mjs"), native("hostFsSessions.mjs"), native("hostFsMachines.mjs")]);
  const roots = { list: async () => [], resolve: async () => null, access: async () => null };
  const store = { find: () => null, list: () => [], has: () => false };
  const sessions = createFsSessions({ roots, chooseFolder: async () => null, isFocused: () => true, isLive: () => true, machines: createMachineFs({ registry, systems, store, confirmShow: no }) });
  const request = new Request("app://files/api/fs", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ op: "hello", machine }) });
  Object.defineProperty(request, "initiatorOrigin", { value: "app://files" });
  return createFsApi({ sessions, frameOf: () => "7:3", log: () => {} }).handle(request);
}

const rowOf = async (call, id) => (await call("GET", "/api/systems")).body.systems.find((row) => row.id === id);

test("POST /api/systems adds a machine: 201 with id, label and kind only", async (t) => {
  const { call } = await rig(t);
  const { status, body } = await call("POST", "/api/systems", office);
  assert.equal(status, 201);
  assert.deepEqual(Object.keys(body.system), ["id", "label", "kind"]);
  assert.deepEqual({ ...body.system, id: "" }, { id: "", label: "Studio", kind: "ssh" });
});

test("every refusal of a machine add has its own error and quotes no host, user or key (MS14, MS16)", async (t) => {
  const down = async ({ routes }) => routes.map(({ name }, i) => ({ name, result: i ? "timeout" : "unreachable" }));
  const split = async () => [{ name: "Office", result: "keys", keys: [ED] }, { name: "VPN", result: "keys", keys: [EC] }];
  const cases = [
    [{ confirmRoutes: no }, office, 403, { error: "system_declined", message: "The system was declined in ASAP's dialog." }],
    [{ confirmKey: no }, office, 403, { error: "system_declined", message: "The system was declined in ASAP's dialog." }],
    [{ inOneBox: async () => ({ refused: true }) }, office, 429, { error: "busy" }],
    [{ scanKeys: down }, office, 502, { error: "unreachable", details: { routes: [{ name: "Office", result: "unreachable" }, { name: "VPN", result: "timeout" }] } }],
    [{ scanKeys: split }, office, 409, { error: "routes_disagree" }],
    [{}, { ...office, routes: [{ name: "Office", host: "-oProxyCommand=x" }] }, 422, { error: "system_refused" }],
  ];
  for (const [machine, body, status, expected] of cases) {
    const answer = await (await rig(t, machine)).call("POST", "/api/systems", body);
    assert.equal(answer.status, status, JSON.stringify(expected));
    const { message, ...rest } = answer.body;
    assert.equal(typeof message, "string");
    assert.deepEqual({ ...rest, ...(expected.message ? { message } : {}) }, expected);
  }
  const twice = await rig(t);
  await twice.call("POST", "/api/systems", office);
  const again = await twice.call("POST", "/api/systems", { ...office, label: "Again" });
  assert.deepEqual([again.status, again.body.error], [409, "system_exists"]);
});

test("GET /api/systems reads an ssh row's state, its route's name and its route names; POST starts the first connection (MS35)", async (t) => {
  const { call, fake } = await rig(t);
  const { id } = (await call("POST", "/api/systems", office)).body.system;
  assert.equal(fake.calls.length, 1, "the first connection starts with the 201");
  await flush();
  assert.deepEqual(await rowOf(call, id), { id, label: "Studio", kind: "ssh", state: "ready", route: "Office", routes: ["Office", "VPN"], databases: 0 });
});

test("POST /api/systems/:id/connect answers {state, route}, 404 for anything but a stored machine, and 20 rapid connects dial twice (MS16)", async (t) => {
  const { call, fake } = await rig(t, {}, failWith(REFUSED));
  const { id } = (await call("POST", "/api/systems", { ...office, routes: [office.routes[0]] })).body.system;
  await flush();
  for (let i = 0; i < 20; i += 1) {
    const answer = await call("POST", `/api/systems/${id}/connect`);
    assert.deepEqual([answer.status, Object.keys(answer.body)], [200, ["state", "route"]]);
    await flush();
  }
  assert.equal(fake.calls.length, 2, "the first sweep and one reset, then the 10 s limit");
  assert.deepEqual(await call("POST", `/api/systems/${id}/connect`), { status: 200, body: { state: "offline", route: null } });
  const address = (await call("POST", "/api/systems", { kind: "address", label: "NAS", host: "nas.local" })).body.system;
  for (const other of [address.id, "local", "unsorted", "0f8e4a52-6f1c-4b8e-9d55-2a7c1e9b3d40"]) {
    assert.deepEqual((await call("POST", `/api/systems/${other}/connect`)).status, 404, other);
  }
});

test("MS49: two stored machines at launch: GET ×3 dials neither and reads both idle; a hello dials that one only", async (t) => {
  const pins = [ED, EC];
  const first = await rig(t, { scanKeys: async (input) => answered(pins.shift())(input) });
  const ids = [];
  for (const label of ["Studio", "Lab"]) ids.push((await first.call("POST", "/api/systems", { ...office, label })).body.system.id);
  await first.machines.stopAll();
  const { call, machines, systems, fake } = await rig(t, {}, serveSftp({}), first.dir);
  for (let i = 0; i < 3; i += 1) {
    const rows = ids.map((id) => rowOf(call, id));
    assert.deepEqual((await Promise.all(rows)).map(({ state, route, routes }) => ({ state, route, routes })), [
      { state: "idle", route: null, routes: ["Office", "VPN"] }, { state: "idle", route: null, routes: ["Office", "VPN"] },
    ]);
  }
  assert.equal(fake.calls.length, 0);
  assert.equal((await helloFrom(machines, systems, ids[0])).status, 200);
  await flush();
  assert.deepEqual(new Set(fake.calls.map((c) => c.args.find((arg) => arg.startsWith("HostKeyAlias=")))), new Set([`HostKeyAlias=asap-${ids[0]}`]));
  assert.equal((await rowOf(call, ids[1])).state, "idle");
  assert.deepEqual(await call("POST", `/api/systems/${ids[1]}/connect`), { status: 200, body: { state: "connecting", route: null } });
});

test("DELETE /api/systems/:id forgets the machine: its link stops, nothing reaches it after, machines/ is empty (MS17)", async (t) => {
  const { call, fake, machines, dir } = await rig(t);
  const { id } = (await call("POST", "/api/systems", office)).body.system;
  await flush();
  assert.equal(fs.readdirSync(path.join(dir, "machines")).length > 0, true);
  assert.deepEqual(await call("DELETE", `/api/systems/${id}`), { status: 200, body: { ok: true } });
  assert.equal(machines.link(id), null, "an op finds no link: NotFound");
  assert.equal((await call("POST", `/api/systems/${id}/connect`)).status, 404);
  assert.equal(fake.children().every((child) => child.exitCode !== null || child.signalCode !== null), true);
  assert.deepEqual(fs.readdirSync(path.join(dir, "machines")), []);
  assert.equal(await rowOf(call, id), undefined);
});

test("F4: a DELETE whose known_hosts removal fails keeps the record and answers 500; the retry removes both", async (t) => {
  const { call, systems, dir } = await rig(t);
  const { id } = (await call("POST", "/api/systems", office)).body.system;
  await flush();
  const pins = path.join(dir, "machines", `${id}.known_hosts`);
  fs.rmSync(pins);
  fs.mkdirSync(pins);
  fs.writeFileSync(path.join(pins, "held"), "");
  const errors = [];
  t.mock.method(console, "error", (...args) => errors.push(args.join(" ")));
  const refused = await call("DELETE", `/api/systems/${id}`);
  assert.equal(refused.status, 500);
  assert.equal(refused.body.error, "machine_not_forgotten");
  assert.equal(systems.find(id)?.id, id, "the record stays while its files do");
  assert.equal((await rowOf(call, id))?.state, "idle");
  assert.equal(errors.length > 0, true, "the failed removal is logged");
  fs.rmSync(pins, { recursive: true });
  assert.deepEqual(await call("DELETE", `/api/systems/${id}`), { status: 200, body: { ok: true } });
  assert.equal(systems.find(id), null);
  assert.deepEqual(fs.readdirSync(path.join(dir, "machines")), []);
});

test("a route that answers with another key reaches the page as {route, note} only (MS31, MS32, MS33)", async (t) => {
  const note = (route) => ({ route, note: "not-this-machine" });
  const cases = [
    [{ "10.0.0.5": failWith(MISMATCH), "nas.local": serveSftp({}) }, { state: "ready", route: "VPN", notes: [note("Office")] }, "ready"],
    [{ "10.0.0.5": failWith(MISMATCH), "nas.local": failWith(DENIED) }, { state: "needs-key", route: null }, "connecting"],
    [{ "10.0.0.5": failWith(MISMATCH), "nas.local": failWith(MISMATCH) }, { state: "key-changed", route: null, notes: [note("Office"), note("VPN")] }, "connecting"],
  ];
  // connect() on a refused login or a changed key sweeps again: the owner may have fixed either.
  for (const [scripts, expected, afterConnect] of cases) {
    const { call, clock } = await rig(t, {}, byHost(scripts));
    const { id } = (await call("POST", "/api/systems", office)).body.system;
    await clock.advance(500);
    const { state, route, notes } = await rowOf(call, id);
    assert.deepEqual({ state, route, ...(expected.notes ? { notes } : {}) }, expected);
    assert.equal((await call("POST", `/api/systems/${id}/connect`)).body.state, afterConnect);
  }
});

test("MS27: on win32 the page API refuses an ssh add before any box or ssh, a stored machine's row carries no state, connect is 404", async (t) => {
  const asked = [];
  const ask = (step, answer) => async (input) => { asked.push(step); return answer(input); };
  const { call: linux, systems, machines, fake, dir } = await rig(t, { confirmRoutes: ask("routes", yes), confirmKey: ask("key", yes), scanKeys: ask("scan", answered(ED)) });
  const { id } = (await linux("POST", "/api/systems", office)).body.system;
  await machines.stopAll();
  const before = fake.calls.length;
  asked.length = 0;
  const { createLocalApi } = await native("localApi.mjs");
  const databases = createDatabases({ file: path.join(dir, "mounts.json"), safeStorage: null, router: () => ({}), confirm: no });
  const api = createLocalApi({ session, registry: { stores: () => [] }, databases, serve: async () => null, systems, machines, platform: "win32" });
  const call = async (method, p, body) => {
    const res = await api(new Request(`app://osionos${p}`, { method, headers: { authorization: "Bearer t", "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) }));
    return { status: res.status, body: await res.json() };
  };
  const added = await call("POST", "/api/systems", { ...office, label: "Lab", routes: [{ name: "Lab", host: "10.0.0.9" }] });
  assert.equal(added.status, 422);
  assert.deepEqual(systems.records().map((r) => r.id), [id]);
  assert.deepEqual(await call("POST", `/api/systems/${id}/connect`), { status: 404, body: { error: "not_found" } });
  const row = (await call("GET", "/api/systems")).body.systems.find((s) => s.id === id);
  assert.deepEqual(row, { id, label: "Studio", kind: "ssh", databases: 0 });
  assert.equal(fake.calls.length, before);
  assert.deepEqual(asked, []);
});

test("h6Machines is on only with the machine registry wired and off Windows; h6Systems stays", async (t) => {
  const { api, systems, machines } = await rig(t);
  const { createLocalApi } = await native("localApi.mjs");
  const caps = async (options) => {
    const local = createLocalApi({ session, registry: { stores: () => [] }, databases: { records: () => [] }, serve: async () => null, systems, ...options });
    return (await (await local(new Request("app://osionos/api/capabilities", { headers: { authorization: "Bearer t" } }))).json()).capabilities;
  };
  const wired = (await (await api(new Request("app://osionos/api/capabilities", { headers: { authorization: "Bearer t" } }))).json()).capabilities;
  assert.deepEqual([wired.h6Machines, wired.h6Systems], [true, true]);
  assert.deepEqual([(await caps({ machines, platform: "linux" })).h6Machines, (await caps({ machines, platform: "darwin" })).h6Machines], [true, true]);
  for (const options of [{ machines, platform: "win32" }, { platform: "linux" }]) {
    const answer = await caps(options);
    assert.deepEqual([Object.hasOwn(answer, "h6Machines"), answer.h6Systems], [false, true], JSON.stringify(Object.keys(options)));
  }
});
