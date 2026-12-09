"use strict";
// Attached databases behind one queue (F14 ruling D2/D3): an attach is kept only when the router
// can open it, and the app's attach needs the owner's yes.
const { describe, it, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { createDatabases, probeClass } = require("../desktop-databases");
const { fieldsFromDsn } = require("../desktop-mounts");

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

