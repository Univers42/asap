"use strict";
// ADR 0091 L10–L12: the owner's data survives a Postgres major change only through a logical
// backup, and a cluster from another major is refused untouched. The pg_dump/pg_restore round
// trip itself runs against real binaries in test/smoke/native-backup.mjs.
const { describe, it, before, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { pathToFileURL } = require("node:url");

const NATIVE = path.join(__dirname, "..", "native");
// The fake postgres is a shell script, which Windows cannot run; the ADR 0091 edition bundles
// Linux binaries only (build-native.sh).
const FAKE_BIN = { skip: process.platform === "win32" && "the fake postgres is a POSIX shell script" };

describe("native backup primitives", () => {
  let dir;
  let backup;
  let fakePostgres;

  before(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "native-backup-"));
    fs.mkdirSync(path.join(dir, "native"));
    fs.copyFileSync(path.join(NATIVE, "backup.mjs"), path.join(dir, "native", "backup.mjs"));
    fs.mkdirSync(path.join(dir, "node_modules", "pg"), { recursive: true });
    fs.writeFileSync(path.join(dir, "node_modules", "pg", "package.json"), '{"name":"pg","main":"index.js"}');
    fs.writeFileSync(path.join(dir, "node_modules", "pg", "index.js"), "module.exports = { Client: class {} }; module.exports.default = module.exports;");
    fakePostgres = path.join(dir, "postgres");
    fs.writeFileSync(fakePostgres, "#!/bin/sh\necho 'postgres (PostgreSQL) 16.4'\n", { mode: 0o755 });
    backup = await import(pathToFileURL(path.join(dir, "native", "backup.mjs")).href);
  });

  after(() => fs.rmSync(dir, { recursive: true, force: true }));

  it("reads the bundled server's major", FAKE_BIN, () => {
    assert.equal(backup.serverMajor(fakePostgres), "16");
  });

  it("accepts no cluster yet and a cluster of the same major", FAKE_BIN, () => {
    const pgdata = path.join(dir, "same", "pgdata");
    backup.assertSameMajor(pgdata, fakePostgres);
    fs.mkdirSync(pgdata, { recursive: true });
    fs.writeFileSync(path.join(pgdata, "PG_VERSION"), "16\n");
    backup.assertSameMajor(pgdata, fakePostgres);
  });

  it("refuses a cluster written by another major, naming both and the backups", FAKE_BIN, () => {
    const pgdata = path.join(dir, "older", "pgdata");
    fs.mkdirSync(pgdata, { recursive: true });
    fs.writeFileSync(path.join(pgdata, "PG_VERSION"), "15\n");
    assert.throws(() => backup.assertSameMajor(pgdata, fakePostgres), /created by PostgreSQL 15, and this ASAP bundles PostgreSQL 16\. It is left untouched\. Restore a backup from .*backups/);
  });

  it("measures the age of the newest finished backup, ignoring partial dumps", () => {
    const data = path.join(dir, "ages");
    assert.equal(backup.lastBackupAgeMs(data), Infinity);
    fs.mkdirSync(backup.backupsDir(data), { recursive: true });
    fs.writeFileSync(path.join(backup.backupsDir(data), "asap-x.dump.partial"), "");
    assert.equal(backup.lastBackupAgeMs(data), Infinity);
    fs.writeFileSync(path.join(backup.backupsDir(data), "asap-1.dump"), "");
    const age = backup.lastBackupAgeMs(data, Date.now() + 5000);
    assert.ok(age >= 4000 && age < 60000, String(age));
  });

  it("recreates a role with its exact flags and quotes a hostile name", () => {
    const sql = backup.roleSql({ rolname: 'we"ird\'role', rolcanlogin: false, rolbypassrls: true, rolinherit: false, rolcreaterole: false, rolcreatedb: false });
    assert.match(sql, /rolname = 'we"ird''role'/);
    assert.match(sql, /CREATE ROLE "we""ird'role" NOLOGIN BYPASSRLS NOINHERIT NOCREATEROLE NOCREATEDB;/);
    assert.match(sql, /ELSE ALTER ROLE "we""ird'role" NOLOGIN BYPASSRLS NOINHERIT/);
  });
});
