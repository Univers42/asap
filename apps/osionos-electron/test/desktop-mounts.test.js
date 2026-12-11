"use strict";
// Attached databases (groot ADR 0091 L19/L20): the router dials only what this validates, never
// ASAP's own ports or an HTTP target, and credentials are sealed by the OS keychain when it exists.
const { describe, it, after } = require("node:test");
const assert = require("node:assert/strict");
const { assertOwnerOnly } = require("./owner-only");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { mountDsn, validMount, trustsLocalSqlServerCertificate, loadMounts, saveMounts } = require("../desktop-mounts");

const SUITE = [54329, 9998, 33001, 4010, 8788, 4000, 4011];
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mounts-"));
after(() => fs.rmSync(dir, { recursive: true, force: true }));

describe("mountDsn", () => {
  it("builds each engine's DSN with percent-encoded credentials", () => {
    assert.equal(mountDsn({ engine: "postgresql", host: "127.0.0.1", port: 5432, user: "app", password: "p@ss:/w", database: "shop" }, SUITE), "postgres://app:p%40ss%3A%2Fw@127.0.0.1:5432/shop");
    assert.equal(mountDsn({ engine: "mariadb", host: "db.lan", user: "u", password: "x", database: "d" }, SUITE), "mysql://u:x@db.lan:3306/d");
    assert.equal(mountDsn({ engine: "mongodb", host: "localhost", database: "app" }, SUITE), "mongodb://localhost:27017/app");
    assert.equal(mountDsn({ engine: "redis", host: "localhost", password: "s", database: "0" }, SUITE), "redis://:s@localhost:6379/0");
    assert.equal(mountDsn({ engine: "mssql", host: "sql.lan", user: "sa", password: "Str0ng!", database: "erp" }, SUITE), "mssql://sa:Str0ng!@sql.lan:1433/erp");
    assert.equal(mountDsn({ engine: "sqlite", file: "/home/me/notes.db" }, SUITE), "/home/me/notes.db");
  });

  it("refuses ASAP's own ports on this computer, but not the same port elsewhere", () => {
    for (const host of ["127.0.0.1", "localhost", "::1"]) {
      assert.throws(() => mountDsn({ engine: "postgresql", host, port: 54329 }, SUITE), /belongs to ASAP itself/);
    }
    assert.equal(mountDsn({ engine: "postgresql", host: "db.lan", port: 54329 }, SUITE), "postgres://db.lan:54329/");
  });

  it("refuses the HTTP adapter, unknown engines and hostile input", () => {
    assert.throws(() => mountDsn({ engine: "http", host: "x" }, SUITE), /Engine must be one of/);
    assert.throws(() => mountDsn({ engine: "__proto__" }, SUITE), /Engine must be one of/);
    assert.throws(() => mountDsn({ engine: "postgresql", host: "a/b@evil" }, SUITE), /Host must be/);
    assert.throws(() => mountDsn({ engine: "postgresql", host: "h", port: 70000 }, SUITE), /Port must be/);
    assert.throws(() => mountDsn({ engine: "postgresql", host: "h", user: "a\nb" }, SUITE), /control characters/);
    assert.throws(() => mountDsn({ engine: "sqlite", file: "relative.db" }, SUITE), /absolute file path/);
    assert.throws(() => mountDsn({ engine: "mssql", host: "h", user: "sa", password: "a@b" }, SUITE), /may not contain @ or \//);
  });
});

describe("validMount", () => {
  it("keeps a UUID id, a trimmed name and the DSN", () => {
    const id = "0b6f1c2a-4c1e-4f7e-9a3b-111111111111";
    const m = validMount({ id, label: " Shop DB ", engine: "postgresql", host: "localhost", database: "shop" }, SUITE);
    assert.equal(m.label, "Shop DB");
    assert.deepEqual(m, { id, engine: "postgresql", label: "Shop DB", dsn: "postgres://localhost:5432/shop", host: "localhost" });
    for (const bad of ["", "shop", "0B6F1C2A-4C1E-4F7E-9A3B-111111111111", "__proto__", `${id}x`]) {
      assert.throws(() => validMount({ id: bad, label: "x", engine: "sqlite", file: "/x.db" }, SUITE), /lowercase UUID/, bad);
    }
    for (const label of ["", "   ", "a".repeat(81), "a\nb"]) {
      assert.throws(() => validMount({ id, label, engine: "sqlite", file: "/x.db" }, SUITE), /Give the database a name/, label);
    }
  });
});

describe("loadMounts / saveMounts", () => {
  const keychain = {
    isEncryptionAvailable: () => true,
    getSelectedStorageBackend: () => "gnome_libsecret",
    encryptString: (t) => Buffer.from(`enc(${t})`),
    decryptString: (b) => b.toString().replace(/^enc\((.*)\)$/s, "$1"),
  };
  const mounts = [{ id: "shop", engine: "postgresql", label: "Shop", dsn: "postgres://u:secret@h:5432/d" }];

  it("seals with the keychain: the password is not in the file, 0600, and reads back", () => {
    const file = path.join(dir, "sealed", "mounts.json");
    assert.equal(saveMounts(file, mounts, keychain), true);
    assert.ok(!fs.readFileSync(file, "utf8").includes("secret"));
    assertOwnerOnly(file);
    assert.deepEqual(loadMounts(file, keychain), mounts);
  });

  it("falls back to a 0600 plain file without a keychain or with basic_text, and says so", () => {
    for (const ss of [undefined, { ...keychain, isEncryptionAvailable: () => false }, { ...keychain, getSelectedStorageBackend: () => "basic_text" }]) {
      const file = path.join(fs.mkdtempSync(path.join(dir, "plain-")), "mounts.json");
      assert.equal(saveMounts(file, mounts, ss), false);
      assertOwnerOnly(file);
      assert.deepEqual(loadMounts(file, ss), mounts);
    }
    assert.deepEqual(loadMounts(path.join(dir, "none.json"), keychain), []);
  });
});

describe("trustsLocalSqlServerCertificate", () => {
  const sqlServer = (host) => ({ engine: "mssql", host, dsn: `mssql://sa:pw@${host}:1433/db` });
  const postgres = { engine: "postgresql", host: "db.example.com", dsn: "postgres://db.example.com:5432/x" };
  it("is yes only when every attached SQL Server was typed as this computer", () => {
    for (const host of ["127.0.0.1", "localhost", "[::1]"]) assert.equal(trustsLocalSqlServerCertificate([sqlServer(host), postgres]), true, host);
    assert.equal(trustsLocalSqlServerCertificate([sqlServer("127.0.0.1"), sqlServer("localhost")]), true);
  });
  it("is no without a SQL Server, with one elsewhere, or with a host that only resembles loopback", () => {
    assert.equal(trustsLocalSqlServerCertificate([postgres]), false);
    assert.equal(trustsLocalSqlServerCertificate([]), false);
    assert.equal(trustsLocalSqlServerCertificate([sqlServer("127.0.0.1"), sqlServer("10.0.0.5")]), false);
    for (const host of ["::ffff:127.0.0.1", "[::ffff:127.0.0.1]", "127.0.0.2", "127.1", "0.0.0.0", "LOCALHOST", "localhost.", "::1", undefined]) {
      assert.equal(trustsLocalSqlServerCertificate([sqlServer(host)]), false, String(host));
    }
  });
  it("is no beside a rediss:// mount or any connection string holding #, whose #insecure the same switch would allow", () => {
    assert.equal(trustsLocalSqlServerCertificate([sqlServer("127.0.0.1"), { engine: "redis", host: "r", dsn: "rediss://r:6379/0" }]), false);
    assert.equal(trustsLocalSqlServerCertificate([sqlServer("127.0.0.1"), { engine: "redis", host: "r", dsn: "redis://r:6379/0#insecure" }]), false);
    assert.equal(trustsLocalSqlServerCertificate([{ engine: "mssql", host: "127.0.0.1", dsn: "mssql://sa:p#w@127.0.0.1:1433/db" }]), false);
  });
});
