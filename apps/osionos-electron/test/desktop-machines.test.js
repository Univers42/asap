"use strict";
// Adding a machine (DESIGN §4.1–4.2, ruling MS14–MS15): the request is checked whole, box 1 names
// every route before anything depends on the host, the host keys come from a scan of each route,
// and box 2 shows the strongest key's fingerprint before the record is sealed with that one key (MS42).
const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { defer } = require("./support/defer.js");
const { createFakeSpawn } = require("./support/fake-ssh-child.js");
const { createFakeClock } = require("./support/fake-clock.js");
const { createSystems, saveSystems, validSystem } = require("../desktop-systems");

const ED = "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIDZUu+S7r1cAf+020w26EUpKY+8txxQ/Kz35q5zdtX56";
const EC = "ecdsa-sha2-nistp256 AAAAE2VjZHNhLXNoYTItbmlzdHAyNTYAAAAIbmlzdHAyNTYAAABBBA92nLGtTzTh7J41lGyGVXQstAoRIt1Js1Z1awxq5Fizukm84nLoG55palOemzHSXjuuuKyehLTEzxTbeziVjNY=";
const RSA = "ssh-rsa AAAAB3NzaC1yc2EAAAADAQABAAABAQC7";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const keychain = {
  isEncryptionAvailable: () => true,
  getSelectedStorageBackend: () => "gnome_libsecret",
  encryptString: (t) => Buffer.from(`enc(${t})`),
  decryptString: (b) => b.toString().replace(/^enc\((.*)\)$/s, "$1"),
};
const yes = async () => true;
const no = async () => false;
const keys = (...lines) => async ({ routes }) => routes.map(({ name }) => ({ name, result: "keys", keys: lines }));
const request = (routes = [{ name: "Office", host: "10.0.0.5" }], extra = {}) => ({ kind: "ssh", label: "Studio", user: "alice", routes, ...extra });

function fresh(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "machines-"));
  defer(t, () => fs.rmSync(dir, { recursive: true, force: true }));
  return path.join(dir, "systems.json");
}
const store = (file, machine) => createSystems({ file, safeStorage: keychain, confirm: yes, machine: { localUser: () => "owner", ...machine } });
const hash = (file) => (fs.existsSync(file) ? crypto.createHash("sha256").update(fs.readFileSync(file)).digest("hex") : "absent");

const REFUSED = [
  ["no routes", { routes: [] }],
  ["seven routes", { routes: Array.from({ length: 7 }, (_, i) => ({ name: `R${i}`, host: `10.0.0.${i}` })) }],
  ["routes not a list", { routes: { name: "a", host: "h" } }],
  ["a route without a name", { routes: [{ host: "10.0.0.5" }] }],
  ["a route name of 41", { routes: [{ name: "x".repeat(41), host: "10.0.0.5" }] }],
  ["a route name with a control character", { routes: [{ name: "a\u0007", host: "10.0.0.5" }] }],
  ["two routes of one name", { routes: [{ name: "Office", host: "10.0.0.5" }, { name: " office ", host: "10.0.0.6" }] }],
  ["a leading dash host", { routes: [{ name: "a", host: "-oProxyCommand=x" }] }],
  ["a zone id (MS5)", { routes: [{ name: "a", host: "fe80::1%eth0" }] }],
  ["a bracketed host", { routes: [{ name: "a", host: "[::1]" }] }],
  ["a host with a space", { routes: [{ name: "a", host: "a b" }] }],
  ["a user with ;", { user: "a;b" }],
  ["a leading dash user", { user: "-oX" }],
  ["port 0", { port: 0 }],
  ["a string port", { port: "22" }],
  ["no label", { label: "" }],
  ["a reserved label", { label: "This computer" }],
];

test("a machine request is checked whole before any box: 422, nothing asked, nothing scanned", async (t) => {
  const file = fresh(t);
  let calls = 0;
  const count = async () => { calls += 1; return true; };
  const machines = store(file, { confirmRoutes: count, confirmKey: count, scanKeys: async () => { calls += 1; return []; } });
  for (const [name, extra] of REFUSED) {
    const e = await machines.add(request(undefined, extra)).catch((error) => error);
    assert.equal(e.status, 422, name);
    assert.doesNotMatch(e.message, /10\.0\.0|eth0|ProxyCommand|a;b|-oX/, `${name}: the message quotes no host or user`);
  }
  assert.equal(calls, 0);
  assert.equal(hash(file), "absent");
  await assert.rejects(store(file, { localUser: () => "Domain\\me" }).add(request(undefined, { user: undefined })), { status: 422 });
});

test("box 1 lists every route in order as name, user, host and port; no user is the local login, no port 22", async (t) => {
  const asked = [];
  const machines = store(fresh(t), { confirmRoutes: async (q) => { asked.push(q); return false; } });
  const routes = [{ name: "Office", host: "10.0.0.5" }, { name: "VPN", host: "nas.local" }];
  await machines.add(request(routes, { user: undefined })).catch(() => {});
  await machines.add(request(routes, { port: 2222 })).catch(() => {});
  assert.deepEqual(asked, [
    { label: "Studio", routes: [{ name: "Office", user: "owner", host: "10.0.0.5", port: 22 }, { name: "VPN", user: "owner", host: "nas.local", port: 22 }] },
    { label: "Studio", routes: [{ name: "Office", user: "alice", host: "10.0.0.5", port: 2222 }, { name: "VPN", user: "alice", host: "nas.local", port: 2222 }] },
  ]);
});

test("MS14: a declined box 1 spawns nothing, leaves systems.json byte-identical, and answers a twin like a fresh host", async (t) => {
  const file = fresh(t);
  await store(file, { confirmRoutes: yes, confirmKey: yes, scanKeys: keys(ED) }).add(request());
  const before = hash(file);
  const { scanHostKeys } = await import("../native/hostKeyScan.mjs");
  const fake = createFakeSpawn(() => {});
  const scanKeys = (scan) => scanHostKeys({ ...scan, spawn: fake.spawn, keyscanPath: "/usr/bin/ssh-keyscan", env: {}, timers: createFakeClock() });
  let keyBoxes = 0;
  for (const confirmRoutes of [no, undefined, async () => "yes"]) {
    const machines = store(file, { confirmRoutes, confirmKey: async () => { keyBoxes += 1; return true; }, scanKeys });
    const twin = await machines.add(request([{ name: "Again", host: "10.0.0.5" }], { label: "Twin" })).catch((e) => e);
    const novel = await machines.add(request([{ name: "New", host: "10.0.0.99" }], { label: "Novel" })).catch((e) => e);
    assert.deepEqual([twin.status, twin.error, twin.message], [novel.status, novel.error, novel.message]);
    assert.deepEqual([twin.status, twin.error], [403, "system_declined"]);
  }
  assert.equal(fake.calls.length, 0);
  assert.equal(keyBoxes, 0);
  assert.equal(hash(file), before);
});

// An ssh-rsa pin line for a fresh key of `bits`: string "ssh-rsa", mpint e, mpint n.
function rsaLine(bits) {
  const { n, e } = crypto.generateKeyPairSync("rsa", { modulusLength: bits }).publicKey.export({ format: "jwk" });
  const field = (buf) => { const size = Buffer.alloc(4); size.writeUInt32BE(buf.length); return Buffer.concat([size, buf]); };
  const mpint = (b64) => { const raw = Buffer.from(b64, "base64url"); return raw[0] & 0x80 ? Buffer.concat([Buffer.from([0]), raw]) : raw; };
  return `ssh-rsa ${Buffer.concat([field(Buffer.from("ssh-rsa")), field(mpint(e)), field(mpint(n))]).toString("base64")}`;
}
const RSA2048 = rsaLine(2048);

test("MS42: a three-type scan pins one line, the ed25519 key, and HostKeyAlgorithms offers only it", async (t) => {
  const machines = store(fresh(t), { confirmRoutes: yes, confirmKey: yes, scanKeys: keys(EC, RSA2048, ED) });
  const added = await machines.add(request());
  assert.deepEqual(machines.find(added.id).ssh.hostKeys, [ED]);
  const { hostKeyAlgorithms } = await import("../native/sshArgv.mjs");
  assert.equal(hostKeyAlgorithms(machines.find(added.id).ssh.hostKeys), "ssh-ed25519");
});

test("MS45: box 2 is asked about the pinned key only: label, type, fingerprint, routes", async (t) => {
  const questions = [];
  const confirmKey = async (question) => { questions.push(question); return true; };
  await store(fresh(t), { confirmRoutes: yes, confirmKey, scanKeys: keys(EC, RSA2048, ED) }).add(request());
  assert.deepEqual(Object.keys(questions[0]).sort(), ["fingerprint", "label", "routes", "type"]);
  assert.equal(questions[0].type, "ssh-ed25519");
});

test("MS42: a scan without ed25519 pins the ecdsa line; an rsa-only one of 2048 bits pins the rsa line", async (t) => {
  const { hostKeyAlgorithms } = await import("../native/sshArgv.mjs");
  const ecdsa = await store(fresh(t), { confirmRoutes: yes, confirmKey: yes, scanKeys: keys(RSA2048, EC) }).add(request());
  assert.deepEqual(ecdsa.ssh.hostKeys, [EC]);
  assert.equal(hostKeyAlgorithms(ecdsa.ssh.hostKeys), "ecdsa-sha2-nistp256");
  const rsa = await store(fresh(t), { confirmRoutes: yes, confirmKey: yes, scanKeys: keys(RSA2048) }).add(request());
  assert.deepEqual(rsa.ssh.hostKeys, [RSA2048]);
  assert.equal(hostKeyAlgorithms(rsa.ssh.hostKeys), "rsa-sha2-512,rsa-sha2-256");
});

test("MS42: an rsa key under 2048 bits is not pinnable: 422 weak_host_key, box 2 never shows, nothing stored", async (t) => {
  const file = fresh(t);
  let keyBoxes = 0;
  const weak = rsaLine(1024);
  const e = await store(file, { confirmRoutes: yes, confirmKey: async () => { keyBoxes += 1; return true; }, scanKeys: keys(weak) }).add(request()).catch((error) => error);
  assert.deepEqual([e.status, e.error], [422, "weak_host_key"]);
  assert.doesNotMatch(e.message, /AAAA|SHA256/);
  assert.equal(keyBoxes, 0);
  assert.equal(hash(file), "absent");
  for (const broken of [RSA, "ssh-rsa AAAA"]) {
    const refused = await store(file, { confirmRoutes: yes, confirmKey: yes, scanKeys: keys(broken) }).add(request()).catch((error) => error);
    assert.deepEqual([refused.status, refused.error], [422, "weak_host_key"], "an rsa blob that does not decode is not pinnable either");
  }
  assert.equal(hash(file), "absent");
});

test("MS42: system_exists compares the pinned key only, not every key the scan read", async (t) => {
  const file = fresh(t);
  await store(file, { confirmRoutes: yes, confirmKey: yes, scanKeys: keys(EC) }).add(request());
  const added = await store(file, { confirmRoutes: yes, confirmKey: yes, scanKeys: keys(ED, EC) }).add(request(undefined, { label: "Other" }));
  assert.deepEqual(added.ssh.hostKeys, [ED]);
});

test("the stored machine has main's ids and the ruled record shape, and the file stays version 1", async (t) => {
  const file = fresh(t);
  const machines = store(file, { confirmRoutes: yes, confirmKey: yes, scanKeys: keys(ED) });
  const added = await machines.add(request([{ name: " Office ", host: "10.0.0.5", id: "evil" }, { name: "VPN", host: "::1" }], { id: "local", hostKeys: [RSA], sources: ["x"] }));
  assert.match(added.id, UUID);
  assert.ok(added.ssh.routes.every((r) => UUID.test(r.id)) && added.ssh.routes[0].id !== added.ssh.routes[1].id);
  assert.deepEqual({ ...added, id: "", createdAt: "", ssh: { ...added.ssh, routes: added.ssh.routes.map(({ name, host }) => ({ name, host })) } },
    { id: "", kind: "ssh", label: "Studio", createdAt: "", sources: [], ssh: { user: "alice", routes: [{ name: "Office", host: "10.0.0.5" }, { name: "VPN", host: "::1" }], hostKeys: [ED] } });
  assert.deepEqual(machines.records(), [added]);
  assert.equal(JSON.parse(keychain.decryptString(Buffer.from(fs.readFileSync(file, "utf8").replace(/^safeStorage:v1:/, ""), "base64"))).version, 1);
});

test("no route answering is 502 unreachable with each route's result by name, and nothing is stored", async (t) => {
  const file = fresh(t);
  let keyBoxes = 0;
  const scanKeys = async () => [{ name: "Office", result: "unreachable" }, { name: "VPN", result: "timeout" }];
  const machines = store(file, { confirmRoutes: yes, confirmKey: async () => { keyBoxes += 1; return true; }, scanKeys });
  const e = await machines.add(request([{ name: "Office", host: "10.0.0.5" }, { name: "VPN", host: "10.0.0.6" }])).catch((error) => error);
  assert.deepEqual([e.status, e.error, e.details], [502, "unreachable", { routes: [{ name: "Office", result: "unreachable" }, { name: "VPN", result: "timeout" }] }]);
  assert.equal(keyBoxes, 0);
  assert.equal(hash(file), "absent");
});

test("routes that answer with different keys are 409 routes_disagree; box 2 never shows and nothing is stored", async (t) => {
  const file = fresh(t);
  let keyBoxes = 0;
  const scanKeys = async () => [{ name: "Office", result: "keys", keys: [ED] }, { name: "VPN", result: "keys", keys: [EC] }, { name: "Down", result: "timeout" }];
  const machines = store(file, { confirmRoutes: yes, confirmKey: async () => { keyBoxes += 1; return true; }, scanKeys });
  const routes = [{ name: "Office", host: "10.0.0.5" }, { name: "VPN", host: "10.0.0.6" }, { name: "Down", host: "10.0.0.7" }];
  const e = await machines.add(request(routes)).catch((error) => error);
  assert.deepEqual([e.status, e.error], [409, "routes_disagree"]);
  assert.equal(keyBoxes, 0);
  assert.equal(hash(file), "absent");
});

test("a machine whose keys one already pins is 409 system_exists, decided only after box 1", async (t) => {
  const file = fresh(t);
  await store(file, { confirmRoutes: yes, confirmKey: yes, scanKeys: keys(ED, EC) }).add(request());
  const before = hash(file);
  const order = [];
  const machines = store(file, { confirmRoutes: async () => { order.push("box 1"); return true; }, confirmKey: yes, scanKeys: async (scan) => { order.push("scan"); return keys(EC, ED)(scan); } });
  const e = await machines.add(request([{ name: "Other way", host: "studio.example.com" }], { label: "Again" })).catch((error) => error);
  assert.deepEqual([e.status, e.error], [409, "system_exists"]);
  assert.deepEqual(order, ["box 1", "scan"]);
  assert.equal(hash(file), before);
});

test("a declined box 2 is the same 403 as box 1 and stores nothing", async (t) => {
  const file = fresh(t);
  const e = await store(file, { confirmRoutes: yes, confirmKey: no, scanKeys: keys(ED) }).add(request()).catch((error) => error);
  const first = await store(file, { confirmRoutes: no }).add(request()).catch((error) => error);
  assert.deepEqual([e.status, e.error, e.message], [first.status, first.error, first.message]);
  assert.equal(hash(file), "absent");
});

test("a box the limiter refuses is 429 busy, and nothing is scanned or stored", async (t) => {
  const file = fresh(t);
  let scans = 0;
  const refused = async () => ({ refused: true });
  const machines = store(file, { inOneBox: refused, confirmRoutes: yes, confirmKey: yes, scanKeys: async () => { scans += 1; return []; } });
  const e = await machines.add(request()).catch((error) => error);
  assert.deepEqual([e.status, e.error], [429, "busy"]);
  assert.equal(scans, 0);
  let boxes = 0;
  const secondRefused = async (ask) => (++boxes === 1 ? { answer: await ask() } : { refused: true });
  const late = await store(file, { inOneBox: secondRefused, confirmRoutes: yes, confirmKey: yes, scanKeys: keys(ED) }).add(request()).catch((error) => error);
  assert.deepEqual([late.status, late.error], [429, "busy"]);
  assert.equal(hash(file), "absent");
});

test("at most 16 machines: the 17th is 422 after box 1 and before any scan; addresses do not count", async (t) => {
  const file = fresh(t);
  const machine = (i) => ({ id: `m${i}`, kind: "ssh", label: `M${i}`, sources: [], createdAt: "2026-12-13T00:00:00.000Z", ssh: { user: "alice", routes: [{ id: `r${i}`, name: "R", host: `10.1.0.${i}` }], hostKeys: [`ssh-ed25519 AAAA${i}`] } });
  const address = validSystem({ kind: "address", label: "NAS", host: "10.9.9.9" }, "a1", "2026-12-13T00:00:00.000Z");
  saveSystems(file, [address, ...Array.from({ length: 16 }, (_, i) => machine(i))], keychain);
  const order = [];
  const machines = store(file, { confirmRoutes: async () => { order.push("box 1"); return true; }, confirmKey: yes, scanKeys: async () => { order.push("scan"); return []; } });
  await assert.rejects(machines.add(request()), { status: 422, message: /16/ });
  assert.deepEqual(order, ["box 1"]);
});

test("an address-only systems.json from P1 lists identically and keeps its records when a machine joins", async (t) => {
  const file = fresh(t);
  const old = [
    { id: "aaaaaaaa-0000-4000-8000-000000000001", kind: "address", label: "NAS", address: { host: "10.9.8.7" }, sources: [], createdAt: "2026-12-11T00:00:00.000Z" },
    { id: "aaaaaaaa-0000-4000-8000-000000000002", kind: "address", label: "VPS", address: { host: "[fd12::7]" }, sources: [], createdAt: "2026-12-11T00:00:01.000Z" },
  ];
  saveSystems(file, old, keychain);
  const machines = store(file, { confirmRoutes: yes, confirmKey: yes, scanKeys: keys(ED) });
  assert.deepEqual(machines.records(), old);
  const added = await machines.add(request());
  assert.deepEqual(machines.records(), [...old, added]);
});
