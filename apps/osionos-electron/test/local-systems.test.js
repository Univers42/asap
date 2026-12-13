"use strict";
// Systems & data P1 over the local API (DESIGN §5 "Local API (additive)"): each /api/databases
// row names its system, app and reach; /api/systems lists, adds and removes address systems under
// the guards /api/databases has. No answer carries a host or a DSN (F10), and without a systems
// store every answer is what it was.
const { describe, it, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const { loadMounts, saveMounts } = require("../desktop-mounts");
const { createDatabases } = require("../desktop-databases");
const { createSystems } = require("../desktop-systems");
const { createAppHandler } = require("../desktop-app-protocol");

const FIXTURE = path.join(__dirname, "fixtures", "mounts-before-systems.json");
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "local-systems-"));
after(() => fs.rmSync(dir, { recursive: true, force: true }));
const keychain = {
  isEncryptionAvailable: () => true,
  getSelectedStorageBackend: () => "gnome_libsecret",
  encryptString: (t) => Buffer.from(`enc(${t})`),
  decryptString: (b) => b.toString().replace(/^enc\((.*)\)$/s, "$1"),
};
const router = { async setMounts() {}, async probeMount() { return { ok: true, tables: 1 }; } };
const session = { verify: (h) => h === "Bearer t" };
// Every host and secret the rig holds, and the keys that would carry one.
const LEAK = /dsn|s3cret|:\/\/|db\.internal|10\.9\.8\.7|notes\.db|"host"|"address":/i;
const [SHOP, BLOG, NOTES, LEDGER] = JSON.parse(fs.readFileSync(FIXTURE, "utf8")).map((m) => m.id);
const LOCAL = { id: "local", label: "This computer", kind: "local" };
const UNSORTED = { id: "unsorted", label: "Unsorted", kind: "address" };
const SERVER_1 = { id: `derived:${SHOP}`, label: "Server 1", kind: "address" };
let n = 0;

async function rig({ wired = true, withApp = false, confirm = async () => true, sealer = keychain } = {}) {
  const { createLocalApi } = await import(pathToFileURL(path.join(__dirname, "..", "native", "localApi.mjs")).href);
  const mountsFile = path.join(dir, `mounts-${++n}.json`);
  fs.copyFileSync(FIXTURE, mountsFile);
  if (withApp) saveMounts(mountsFile, loadMounts(mountsFile, null).map((m) => (m.id === NOTES ? { ...m, app: { kind: "manual", name: "Notebook" } } : m)), null);
  const databases = createDatabases({ file: mountsFile, safeStorage: null, router: () => router, confirm: async () => true });
  const systemsFile = path.join(dir, `systems-${n}.json`);
  const systems = wired ? createSystems({ file: systemsFile, safeStorage: sealer, confirm }) : null;
  const api = createLocalApi({ session, registry: { stores: () => [] }, databases, serve: async () => new Response("{}"), systems });
  const call = async (method, p, body) => {
    const res = await api(new Request(`app://osionos${p}`, { method, headers: { authorization: "Bearer t", "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) }));
    const text = await res.text();
    assert.doesNotMatch(text, LEAK, `${method} ${p} leaked a host or a connection string`);
    return { status: res.status, body: JSON.parse(text) };
  };
  return { api, call, mountsFile, systemsFile };
}
const office = { kind: "address", label: "Office", host: "DB.internal" };

describe("GET /api/databases with systems", () => {
  it("names each row's system, app and reach; a row with no app has no app key", async () => {
    const { call } = await rig({ withApp: true });
    const added = (await call("POST", "/api/systems", office)).body.system;
    const { status, body } = await call("GET", "/api/databases");
    assert.equal(status, 200);
    assert.deepEqual(body, { databases: [
      { id: SHOP, name: "Shop", engine: "postgresql", system: { id: added.id, label: "Office", kind: "address" }, reach: "named" },
      { id: BLOG, name: "Blog (attached before 0.6.2)", engine: "mysql", system: UNSORTED, reach: "unknown" },
      { id: NOTES, name: "Notes", engine: "sqlite", system: LOCAL, app: { kind: "manual", name: "Notebook" }, reach: "file" },
      { id: LEDGER, name: "Ledger", engine: "mssql", system: LOCAL, reach: "loopback" },
    ] });
  });

  it("puts a host no system names in a numbered server", async () => {
    const { call } = await rig();
    assert.deepEqual((await call("GET", "/api/databases")).body.databases[0].system, SERVER_1);
  });

  it("still lists every database when systems.json cannot be read, by address alone", async () => {
    const { call, systemsFile } = await rig();
    fs.writeFileSync(systemsFile, "{not json", { mode: 0o600 });
    const rows = (await call("GET", "/api/databases")).body.databases;
    assert.deepEqual(rows.map((r) => [r.id, r.system.id]), [[SHOP, SERVER_1.id], [BLOG, "unsorted"], [NOTES, "local"], [LEDGER, "local"]]);
    assert.equal((await call("GET", "/api/systems")).status, 500);
    assert.equal((await call("POST", "/api/systems", office)).status, 500);
    assert.equal(fs.readFileSync(systemsFile, "utf8"), "{not json");
  });

  // Ruling systems-p1 F2/S2: a keychain that cannot open systems.json throws from decryptString.
  it("still lists every database when the keychain cannot open systems.json, and says so in one fixed line", async () => {
    const locked = { ...keychain, decryptString: () => { throw new Error("decrypt failed for 10.9.8.7"); } };
    const { call, systemsFile } = await rig({ sealer: locked });
    fs.writeFileSync(systemsFile, "safeStorage:v1:AAAA", { mode: 0o600 });
    const listed = await call("GET", "/api/databases");
    assert.equal(listed.status, 200);
    assert.equal(listed.body.databases.length, 4);
    for (const [method, body] of [["GET"], ["POST", office]]) {
      const refused = await call(method, "/api/systems", body);
      assert.deepEqual(refused, { status: 503, body: { error: "locked", message: "The keychain did not open ASAP's saved databases. Quit ASAP, open it again and choose Allow." } }, method);
    }
    assert.equal(fs.readFileSync(systemsFile, "utf8"), "safeStorage:v1:AAAA");
  });

  it("refuses to add to a systems.json from a newer ASAP, and leaves it as it is", async () => {
    const { call, systemsFile } = await rig();
    const newer = JSON.stringify({ version: 2, systems: [] });
    fs.writeFileSync(systemsFile, newer, { mode: 0o600 });
    const refused = await call("POST", "/api/systems", office);
    assert.deepEqual([refused.status, refused.body.error], [500, "systems_unreadable"]);
    assert.match(refused.body.message, /version 2/);
    assert.equal(fs.readFileSync(systemsFile, "utf8"), newer);
  });
});

describe("GET and POST /api/systems", () => {
  it("lists This computer, the stored systems and the derived ones, each with its count", async () => {
    const { call } = await rig();
    assert.deepEqual((await call("GET", "/api/systems")).body, { systems: [
      { ...LOCAL, databases: 2 }, { ...SERVER_1, databases: 1 }, { ...UNSORTED, databases: 1 },
    ] });
    const nas = (await call("POST", "/api/systems", { kind: "address", label: "NAS", host: "10.9.8.7" })).body.system;
    assert.deepEqual((await call("GET", "/api/systems")).body.systems.map((s) => [s.id, s.databases]),
      [["local", 2], [nas.id, 0], [SERVER_1.id, 1], ["unsorted", 1]]);
  });

  it("adds an address system and answers its id, name and kind, never its host", async () => {
    const { call, systemsFile } = await rig();
    const created = await call("POST", "/api/systems", { ...office, id: "local", sources: ["docker"] });
    assert.equal(created.status, 201);
    assert.deepEqual(Object.keys(created.body.system), ["id", "label", "kind"]);
    assert.deepEqual([created.body.system.label, created.body.system.kind], ["Office", "address"]);
    assert.notEqual(created.body.system.id, "local");
    assert.ok(fs.readFileSync(systemsFile, "utf8").startsWith("safeStorage:v1:"));
  });

  it("refuses a second system for one host, other kinds, bad names and hosts", async () => {
    const { call } = await rig();
    const kept = (await call("POST", "/api/systems", office)).body.system;
    const twin = await call("POST", "/api/systems", { kind: "address", label: "Other", host: "db.internal" });
    assert.deepEqual([twin.status, twin.body.error], [409, "system_refused"]);
    assert.match(twin.body.message, /"Office" already names this host/);
    for (const body of [{ ...office, kind: "ssh" }, { ...office, kind: "local" }, { ...office, label: "" }, { ...office, host: "http://x" }]) {
      assert.equal((await call("POST", "/api/systems", body)).status, 422, JSON.stringify(body));
    }
    // Shop's host is Office's now, so its numbered server is gone; nothing refused was stored.
    assert.deepEqual((await call("GET", "/api/systems")).body.systems.map((s) => [s.id, s.databases]),
      [["local", 2], [kept.id, 1], ["unsorted", 1]]);
  });
});

// Ruling systems-p1 F1/S1: without the owner's yes, a stored host and a fresh one look the same.
describe("POST /api/systems asks the owner", () => {
  it("answers a declined dialog the same for a stored host and a fresh one, and writes nothing", async () => {
    const owner = { says: true };
    const { call, systemsFile } = await rig({ confirm: async () => owner.says });
    assert.equal((await call("POST", "/api/systems", office)).status, 201);
    const before = fs.readFileSync(systemsFile);
    owner.says = false;
    const twin = await call("POST", "/api/systems", { ...office, label: "Other" });
    const novel = await call("POST", "/api/systems", { ...office, label: "New", host: "10.0.0.6" });
    assert.deepEqual(twin, novel);
    assert.equal(twin.status, 403);
    assert.deepEqual(fs.readFileSync(systemsFile), before);
  });

  it("answers 403 over HTTP when the owner declines, and stores nothing", async () => {
    const { call, systemsFile } = await rig({ confirm: async () => false });
    const refused = await call("POST", "/api/systems", office);
    assert.deepEqual(refused, { status: 403, body: { error: "system_declined", message: "The system was declined in ASAP's dialog." } });
    assert.equal(fs.existsSync(systemsFile), false);
  });
});

describe("DELETE /api/systems/:id", () => {
  it("refuses while a database still belongs to the system, and says so", async () => {
    const { call } = await rig();
    const id = (await call("POST", "/api/systems", office)).body.system.id;
    assert.deepEqual(await call("DELETE", `/api/systems/${id}`), { status: 409, body: {
      error: "system_in_use", message: "1 attached database still belongs to this system; detach it first.",
    } });
    assert.equal((await call("DELETE", `/api/databases/${SHOP}`)).status, 200);
    assert.deepEqual(await call("DELETE", `/api/systems/${id}`), { status: 200, body: { ok: true } });
    assert.equal((await call("GET", "/api/systems")).body.systems.some((s) => s.id === id), false);
  });

  it("removes an empty one; This computer is refused, and an unknown or derived id is not found", async () => {
    const { call } = await rig();
    const nas = (await call("POST", "/api/systems", { kind: "address", label: "NAS", host: "10.9.8.7" })).body.system;
    assert.deepEqual(await call("DELETE", `/api/systems/${nas.id}`), { status: 200, body: { ok: true } });
    assert.equal((await call("DELETE", "/api/systems/local")).status, 422);
    for (const id of [nas.id, "aaaaaaaa-0000-4000-8000-000000000009", SERVER_1.id, "unsorted"]) {
      assert.deepEqual(await call("DELETE", `/api/systems/${encodeURIComponent(id)}`), { status: 404, body: { error: "not_found", message: "No such system." } }, id);
    }
  });
});

describe("POST /api/databases and the owner's system pick", () => {
  const pg = (extra) => ({ engine: "postgresql", name: "Cache", dsn: "postgresql://app:s3cret@127.0.0.1:5432/cache", ...extra });

  it("keeps This computer or a stored system, and the pick wins over the address", async () => {
    const { call, mountsFile } = await rig();
    const id = (await call("POST", "/api/systems", office)).body.system.id;
    const made = await call("POST", "/api/databases", pg({ systemId: id }));
    assert.equal(made.status, 201);
    assert.deepEqual(Object.keys(made.body.database), ["id", "name", "engine"]);
    assert.equal(loadMounts(mountsFile, null).at(-1).systemId, id);
    const row = (await call("GET", "/api/databases")).body.databases.at(-1);
    assert.deepEqual([row.system.label, row.reach], ["Office", "loopback"]);
    assert.equal((await call("POST", "/api/databases", pg({ systemId: "local" }))).status, 201);
  });

  it("refuses a system that is not stored, and leaves mounts.json alone", async () => {
    const { call, mountsFile } = await rig();
    const before = fs.readFileSync(mountsFile, "utf8");
    for (const systemId of ["aaaaaaaa-0000-4000-8000-000000000009", SERVER_1.id, "unsorted", "", null, 7]) {
      const refused = await call("POST", "/api/databases", pg({ systemId }));
      assert.equal(refused.status, 422, String(systemId));
      assert.match(refused.body.message, /system/, String(systemId));
    }
    assert.equal(fs.readFileSync(mountsFile, "utf8"), before);
  });

  // Ruling systems-p1 F4/S4: ["<stored id>"] printed as the id, so find() matched it and an array was stored.
  it("refuses a pick that is not a string, even one that prints as a stored id", async () => {
    const { call, mountsFile } = await rig();
    const id = (await call("POST", "/api/systems", office)).body.system.id;
    const before = fs.readFileSync(mountsFile, "utf8");
    for (const systemId of [[id], ["local"], {}, true]) {
      const refused = await call("POST", "/api/databases", pg({ systemId }));
      assert.equal(refused.status, 422, JSON.stringify(systemId));
      assert.match(refused.body.message, /system/, JSON.stringify(systemId));
    }
    assert.equal(fs.readFileSync(mountsFile, "utf8"), before);
  });

  it("without a systems store, ignores the pick as it always did", async () => {
    const { call, mountsFile } = await rig({ wired: false });
    assert.equal((await call("POST", "/api/databases", pg({ systemId: "aaaaaaaa-0000-4000-8000-000000000009" }))).status, 201);
    assert.equal(Object.hasOwn(loadMounts(mountsFile, null).at(-1), "systemId"), false);
  });
});

describe("the guards and the capability", () => {
  const ROUTES = ["GET /api/systems", "POST /api/systems", "POST /api/systems/:id/connect", "DELETE /api/systems/:id"];

  it("needs the session, a JSON body, and the app's own origin", async () => {
    const { api } = await rig();
    for (const [method, p] of [["GET", "/api/systems"], ["POST", "/api/systems"], ["DELETE", "/api/systems/local"]]) {
      assert.equal((await api(new Request(`app://osionos${p}`, { method }))).status, 401, `${method} ${p}`);
    }
    const handler = createAppHandler({ net: {}, rendererDir: dir, baasTarget: "http://127.0.0.1:1", rendererPolicy: "", rendererCspHeader: "content-security-policy", localApi: api });
    const send = (method, p, headers, body) => handler(new Request(`app://osionos${p}`, { method, headers: { authorization: "Bearer t", ...headers }, body }));
    const json = { "content-type": "application/json" };
    assert.equal((await send("POST", "/api/systems", { ...json, origin: "app://terminal" }, JSON.stringify(office))).status, 403);
    assert.equal((await send("DELETE", "/api/systems/local", { origin: "http://127.0.0.1:4000" })).status, 403);
    assert.equal((await send("POST", "/api/systems", { "content-type": "text/plain" }, JSON.stringify(office))).status, 415);
    assert.equal((await send("POST", "/api/systems", json, "{not json")).status, 400);
    assert.equal((await send("POST", "/api/systems", { ...json, "content-length": String(33 * 1024 * 1024) }, "{}")).status, 413);
    assert.equal((await send("POST", "/api/systems", json, JSON.stringify(office))).status, 201);
  });

  it("serves the routes and h6Systems only with a systems store and a databases store", async () => {
    const wired = await rig();
    assert.deepEqual(ROUTES.filter((r) => !wired.api.routes.includes(r)), []);
    assert.equal((await wired.call("GET", "/api/capabilities")).body.capabilities.h6Systems, true);
    const bare = await rig({ wired: false });
    assert.deepEqual(ROUTES.filter((r) => bare.api.routes.includes(r)), []);
    assert.equal(Object.hasOwn((await bare.call("GET", "/api/capabilities")).body.capabilities, "h6Systems"), false);
    assert.equal((await bare.call("GET", "/api/systems")).status, 404);
    assert.deepEqual(Object.keys((await bare.call("GET", "/api/databases")).body.databases[0]), ["id", "name", "engine"]);
  });
});
