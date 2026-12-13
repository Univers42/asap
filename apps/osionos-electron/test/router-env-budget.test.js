"use strict";
// The router takes every mount in one NANO_MOUNTS variable (ruling offer-no-dead-end ND9): a list
// past the OS's limit for one variable would fail the restart itself, so it is refused before.
const { describe, it, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const { MOUNTS_MAX, createDatabases } = require("../desktop-databases");
const { routerMountsJson, fitsRouterEnv, saveMounts, loadMounts } = require("../desktop-mounts");

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "router-env-"));
after(() => fs.rmSync(dir, { recursive: true, force: true }));
let n = 0;
const uuid = (i) => `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`;
const DSN_MAX = 2048;
const longDsn = (i) => {
  const head = "postgres://app:";
  const tail = `@db${i}.example.com:5432/shop`;
  return `${head}${"p".repeat(DSN_MAX - head.length - tail.length)}${tail}`;
};
const long = (i) => ({ id: uuid(i), engine: "postgresql", label: `Remote ${i}`, dsn: longDsn(i), host: `db${i}.example.com` });
const sqlite = (i) => ({ id: uuid(i), engine: "sqlite", label: `notes-${i}.db`, dsn: path.join(dir, `notes-${i}.db`) });

function store(stored = []) {
  const file = path.join(dir, `mounts-${++n}.json`);
  if (stored.length > 0) saveMounts(file, stored, null);
  const router = {
    calls: [],
    async setMounts(next) { this.calls.push(next.length); },
    async probeMount() { return { ok: true, tables: 1 }; },
  };
  const databases = createDatabases({ file, safeStorage: null, router: () => router, confirm: async () => true });
  return { file, router, databases };
}

describe("fitsRouterEnv (ND9)", () => {
  it(`${MOUNTS_MAX} mounts with ${DSN_MAX}-char DSNs do not fit, on any platform`, () => {
    const mounts = Array.from({ length: MOUNTS_MAX }, (_, i) => long(i));
    assert.equal(longDsn(1).length, DSN_MAX);
    assert.equal(fitsRouterEnv(mounts, "linux"), false);
    assert.equal(fitsRouterEnv(mounts, "darwin"), false);
    assert.equal(fitsRouterEnv(mounts, "win32"), false);
  });

  it(`${MOUNTS_MAX} SQLite mounts fit, on any platform`, () => {
    const mounts = Array.from({ length: MOUNTS_MAX }, (_, i) => sqlite(i));
    for (const platform of ["linux", "darwin", "win32"]) assert.equal(fitsRouterEnv(mounts, platform), true, platform);
  });

  it("measures exactly the text the router child puts in NANO_MOUNTS", async () => {
    const { routerMounts } = await import(pathToFileURL(path.join(__dirname, "..", "native", "routerChild.mjs")).href);
    const mounts = [long(1), sqlite(2), { ...long(3), engine: "mongodb", label: "Ünïcode ✓" }];
    assert.equal(routerMountsJson(mounts), routerMounts(mounts));
  });
});

describe("every router restart is checked first (ND9)", () => {
  it(`an attach onto ${MOUNTS_MAX - 1} long DSNs is refused with a 422, and the router never saw the list`, async () => {
    const stored = Array.from({ length: MOUNTS_MAX - 1 }, (_, i) => long(i));
    const { file, router, databases } = store(stored);
    const input = { id: uuid(500), label: "One more", engine: "postgresql", host: "db500.example.com", port: "5432", user: "app", password: "p".repeat(1990), database: "shop" };
    await assert.rejects(databases.attach(input), (e) => e.status === 422 && /too long/.test(e.message));
    assert.deepEqual(router.calls, []);
    assert.equal(loadMounts(file, null).length, MOUNTS_MAX - 1);
  });

  it("a folder attach onto long DSNs is refused with a 422 before any restart", async () => {
    const folder = fs.mkdtempSync(path.join(dir, "folder-"));
    fs.writeFileSync(path.join(folder, "notes.db"), Buffer.from("SQLite format 3\0", "latin1"));
    const stored = Array.from({ length: MOUNTS_MAX - 1 }, (_, i) => long(i));
    const { file, router, databases } = store(stored);
    await assert.rejects(databases.offerFolder(folder, async () => "attach"), (e) => e.status === 422 && /too long/.test(e.message));
    assert.deepEqual(router.calls, []);
    assert.equal(loadMounts(file, null).length, MOUNTS_MAX - 1);
  });

  it("a detach whose survivors are still too long is refused, and the mounts are kept", async () => {
    const stored = Array.from({ length: MOUNTS_MAX }, (_, i) => long(i));
    const { file, router, databases } = store(stored);
    await assert.rejects(databases.detach(uuid(0)), (e) => e.status === 422 && /too long/.test(e.message));
    assert.deepEqual(router.calls, []);
    assert.equal(loadMounts(file, null).length, MOUNTS_MAX);
  });

  it(`a folder of ${MOUNTS_MAX} SQLite files is attached in one restart`, async () => {
    const folder = fs.mkdtempSync(path.join(dir, "many-"));
    for (let i = 0; i < MOUNTS_MAX; i++) fs.writeFileSync(path.join(folder, `notes-${i}.db`), Buffer.from("SQLite format 3\0", "latin1"));
    const { file, router, databases } = store();
    const result = await databases.offerFolder(folder, async () => "attach");
    assert.equal(result.attached.length, MOUNTS_MAX);
    assert.deepEqual(router.calls, [MOUNTS_MAX]);
    assert.equal(loadMounts(file, null).length, MOUNTS_MAX);
  });
});
