"use strict";
// Attached databases behind one queue (F14 ruling D2/D3): an attach is kept only when the router
// can open it, the app's attach needs the owner's yes, and no answer of /api/databases carries a DSN.
const { describe, it, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const { createDatabases, probeClass } = require("../desktop-databases");
const { fieldsFromDsn, loadMounts, saveMounts } = require("../desktop-mounts");

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "databases-"));
after(() => fs.rmSync(dir, { recursive: true, force: true }));
let n = 0;

// A router that opens every database except those on host "down", and records each restart.
function fakeRouter() {
  const restarts = [];
  let mounts = [];
  return {
    restarts,
    async setMounts(next) { await new Promise((r) => setTimeout(r, 5)); mounts = next; restarts.push(next.map((m) => m.id)); },
    async probeMount(id) {
      const m = mounts.find((x) => x.id === id);
      return m && !m.dsn.includes("@down") && !m.dsn.includes("//down") ? { ok: true, tables: 2 } : { ok: false, message: "connection refused" };
    },
  };
}

function store({ confirm = async () => true, router = fakeRouter() } = {}) {
  const file = path.join(dir, `mounts-${++n}.json`);
  return { router, file, databases: createDatabases({ file, safeStorage: null, router: () => router, confirm }) };
}

const pg = (host = "127.0.0.1") => ({ engine: "postgresql", name: "Shop", dsn: `postgresql://app:s3cret@${host}:5432/shop` });

describe("createDatabases", () => {
  it("opens a MongoDB whose login lives in the admin database, and keeps that in the stored mount", async () => {
    const router = fakeRouter();
    const tried = [];
    router.setMounts = ((set) => async (next) => { tried.push(next.at(-1)?.dsn); return set(next.map((m) => (m.engine === "mongodb" && !m.dsn.includes("authSource=admin") ? { ...m, dsn: "mongodb://down" } : m))); })(router.setMounts);
    const { databases } = store({ router });
    const id = "5b2f3c1e-0000-4000-8000-000000000001";
    await databases.attach({ id, label: "Issues", engine: "mongodb", host: "127.0.0.1", port: "27017", user: "app", password: "pw", database: "tracker" });
    assert.deepEqual(tried, ["mongodb://app:pw@127.0.0.1:27017/tracker", "mongodb://app:pw@127.0.0.1:27017/tracker?authSource=admin"]);
    assert.equal(databases.find(id).dsn, "mongodb://app:pw@127.0.0.1:27017/tracker?authSource=admin");
  });

  it("serialises concurrent attaches so neither is lost", async () => {
    const { databases, router } = store();
    await Promise.all([databases.attachDsn(pg()), databases.attachDsn({ ...pg(), name: "Two" })]);
    assert.deepEqual(databases.list().map((m) => m.label).sort(), ["Shop", "Two"]);
    assert.equal(router.restarts.at(-1).length, 2);
  });

  it("undoes an attach the router cannot open, and keeps nothing on disk", async () => {
    const { databases, router, file } = store();
    await assert.rejects(databases.attachDsn(pg("down")), (e) => e.status === 422);
    assert.deepEqual(databases.list(), []);
    assert.deepEqual(router.restarts.at(-1), []);
    assert.ok(!fs.existsSync(file) || JSON.parse(fs.readFileSync(file, "utf8")).length === 0);
  });

  it("refuses a SQLite path with no file there, before the dialog and before the router", async () => {
    let asked = false;
    const { databases, router } = store({ confirm: async () => { asked = true; return true; } });
    const missing = path.join(dir, "typo.db");
    await assert.rejects(databases.attachDsn({ engine: "sqlite", name: "Notes", dsn: missing }), (e) => e.status === 422 && /no database file/.test(e.message));
    await assert.rejects(databases.attach({ id: "5b2f3c1e-0000-4000-8000-000000000009", label: "Notes", engine: "sqlite", file: missing }), (e) => e.status === 422);
    assert.equal(asked, false);
    assert.equal(router.restarts.length, 0);
    assert.equal(fs.existsSync(missing), false);
    fs.writeFileSync(missing, "");
    assert.equal((await databases.attachDsn({ engine: "sqlite", name: "Notes", dsn: missing })).mount.engine, "sqlite");
  });

  it("refuses the app's attach when the owner declines the dialog", async () => {
    let asked = null;
    const { databases, router } = store({ confirm: async (q) => { asked = q; return false; } });
    await assert.rejects(databases.attachDsn(pg()), (e) => e.status === 403);
    assert.deepEqual(asked, { engine: "postgresql", name: "Shop", where: "127.0.0.1:5432" });
    assert.equal(router.restarts.length, 0, "the router never dialled");
  });

  it("answers 503 when no router ships", async () => {
    const databases = createDatabases({ file: path.join(dir, "none.json"), safeStorage: null, router: () => null, confirm: async () => true });
    await assert.rejects(databases.attachDsn(pg()), (e) => e.status === 503);
  });

  it("detaches and reports probe results the way the bridge does", async () => {
    const { databases } = store();
    const { mount } = await databases.attachDsn(pg());
    const probe = await databases.probe(mount.id);
    assert.equal(probe.ok, true);
    assert.equal(typeof probe.ms, "number");
    await databases.detach(mount.id);
    assert.deepEqual(databases.list(), []);
  });
});

describe("probeClass", () => {
  it("reads the router's wording, and calls anything unfamiliar refused", () => {
    assert.equal(probeClass("operation timed out"), "timeout");
    assert.equal(probeClass("failed to resolve host"), "unreachable");
    assert.equal(probeClass("something odd"), "refused");
  });
});

describe("fieldsFromDsn", () => {
  it("splits a connection string and refuses options it would have to drop", () => {
    assert.deepEqual(fieldsFromDsn("postgresql", "postgresql://u:p%40ss@127.0.0.1:5432/db"), { engine: "postgresql", host: "127.0.0.1", port: "5432", user: "u", password: "p@ss", database: "db" });
    assert.throws(() => fieldsFromDsn("postgresql", "postgresql://u:p@h/db?sslmode=require"), /Options after \?/);
    assert.throws(() => fieldsFromDsn("postgresql", "mysql://u:p@h/db"), /starts with/);
    assert.throws(() => fieldsFromDsn("cockroachdb", "postgresql://h/db"), /Engine must be/);
    assert.equal(fieldsFromDsn("mssql", "sqlserver://sa:x@sql.lan:1433;database=erp").database, "erp");
    assert.equal(fieldsFromDsn("sqlite", "sqlite:///home/me/a.db").file, "/home/me/a.db");
  });
});

describe("/api/databases on the files edition (contract)", () => {
  it("serves every route, and no answer carries a DSN", async () => {
    const { createLocalApi } = await import(pathToFileURL(path.join(__dirname, "..", "native", "localApi.mjs")).href);
    const { databases } = store();
    const facade = [];
    const serve = async (method, p, readBody) => { facade.push(`${method} ${p}`); if (method === "POST") await readBody(); return new Response('{"ok":true}', { status: 200 }); };
    const session = { verify: (h) => h === "Bearer t" };
    const api = createLocalApi({ session, registry: { stores: () => [] }, databases, serve });
    const call = async (method, p, body) => {
      const res = await api(new Request(`app://osionos${p}`, { method, headers: { authorization: "Bearer t", "content-type": "application/json" }, body: body && JSON.stringify(body) }));
      const text = await res.text();
      assert.doesNotMatch(text, /dsn|s3cret|postgresql:\/\//i, `${method} ${p} leaked a connection string`);
      return { status: res.status, body: JSON.parse(text) };
    };
    const created = await call("POST", "/api/databases?workspaceId=w", pg());
    assert.equal(created.status, 201);
    const id = created.body.database.id;
    assert.deepEqual((await call("GET", "/api/databases?plane=external&workspaceId=w")).body, { databases: [{ id, name: "Shop", engine: "postgresql" }] });
    assert.equal((await call("POST", `/api/databases/${id}/test`)).body.ok, true);
    assert.deepEqual(await call("GET", `/api/databases/${id}/probe`), { status: 200, body: { available: false } });
    assert.equal((await call("GET", "/api/databases/00000000-0000-4000-8000-000000000000/probe")).status, 404);
    for (const [m, p] of [["GET", "descriptor"], ["GET", "schema"], ["POST", "schema/ddl"], ["POST", "tables/my%20table"], ["GET", "automations"]]) {
      assert.equal((await call(m, `/api/databases/${id}/${p}`, m === "POST" ? {} : undefined)).status, 200, `${m} ${p}`);
    }
    assert.deepEqual(facade, ["GET /mounts/" + id + "/descriptor", `GET /${id}/schema`, `POST /${id}/schema/ddl`, `POST /${id}/tables/my%20table`, `GET /${id}/automations`]);
    assert.equal((await call("DELETE", "/api/databases/00000000-0000-4000-8000-000000000000")).status, 404);
    assert.equal((await call("DELETE", `/api/databases/${id}`)).status, 200);
    assert.equal((await call("GET", "/api/capabilities")).body.capabilities.h6Attach, true);
    assert.equal((await api(new Request("app://osionos/api/databases"))).status, 401);
  });

  it("answers 404 not_found for an unknown database id on DELETE, POST test, and GET probe", async () => {
    const { createLocalApi } = await import(pathToFileURL(path.join(__dirname, "..", "native", "localApi.mjs")).href);
    const { databases } = store();
    const api = createLocalApi({ session: { verify: (h) => h === "Bearer t" }, registry: { stores: () => [] }, databases, serve: async () => new Response("{}", { status: 200 }) });
    const missing = "00000000-0000-4000-8000-000000000000";
    for (const [method, p] of [["DELETE", `/api/databases/${missing}`], ["POST", `/api/databases/${missing}/test`], ["GET", `/api/databases/${missing}/probe`]]) {
      const res = await api(new Request(`app://osionos${p}`, { method, headers: { authorization: "Bearer t" } }));
      assert.equal(res.status, 404, `${method} ${p}`);
      assert.equal((await res.json()).error, "not_found", `${method} ${p}`);
    }
  });

  it("writes nothing to mounts.json on attach, attachFolder, offerFolder or detach while locked, and loadMounts throws (KA5)", async () => {
    const file = path.join(dir, "locked-mounts.json");
    const dbFile = path.join(dir, "locked-sample.db");
    fs.writeFileSync(dbFile, "");
    const keychain = {
      isEncryptionAvailable: () => true,
      getSelectedStorageBackend: () => "keychain",
      encryptString: (t) => Buffer.from(`enc(${t})`),
      decryptString: (b) => b.toString().replace(/^enc\((.*)\)$/s, "$1"),
    };
    const id = "5b2f3c1e-0000-4000-8000-000000000042";
    saveMounts(file, [{ id, engine: "sqlite", label: "Sample", dsn: dbFile }], keychain);
    const before = fs.readFileSync(file);
    const locked = { ...keychain, decryptString: () => { throw new Error("denied"); } };
    assert.throws(() => loadMounts(file, locked), { code: "KEYCHAIN_LOCKED", status: 503 });
    const databases = createDatabases({
      file, safeStorage: locked, router: () => fakeRouter(),
      confirm: async () => true, chooseFolder: async () => dir, confirmFolder: async () => true,
    });
    await assert.rejects(databases.attach({ id: "5b2f3c1e-0000-4000-8000-000000000043", label: "Two", engine: "sqlite", file: dbFile }), { code: "KEYCHAIN_LOCKED" });
    await assert.rejects(databases.attachFolder(), { code: "KEYCHAIN_LOCKED" });
    await assert.rejects(databases.offerFolder(dir, async () => "attach"), { code: "KEYCHAIN_LOCKED" });
    await assert.rejects(databases.detach(id), { code: "KEYCHAIN_LOCKED" });
    assert.deepEqual(fs.readFileSync(file), before);
  });
});
