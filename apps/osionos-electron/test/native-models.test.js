"use strict";
// The native edition builds its schema from the shared model order (ORDER, written by
// build-native.sh from scripts/apply-models.sh) with the same ledger hosted keeps. A fresh
// database meets a few files before the ones they need, so failures are retried in passes.
// The bridge answers 503 until the session tables exist, so a file that never applies
// must stop the boot. No supervisor smoke run here; this proves the runner and its wiring.
const { describe, it, before, after, beforeEach } = require("node:test");
const assert = require("node:assert/strict");
const { assertOwnerOnly } = require("./owner-only");
const crypto = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { pathToFileURL } = require("node:url");

const NATIVE = path.join(__dirname, "..", "native");
const sha = (text) => crypto.createHash("sha256").update(text).digest("hex");

describe("native model runner", () => {
  let dir;
  let models;
  let runner;
  const db = globalThis;

  // Writes ORDER plus one file per name; a file's SQL is its own name, so the log reads plainly.
  function writeModels(names) {
    fs.rmSync(models, { recursive: true, force: true });
    fs.mkdirSync(models);
    for (const name of names) fs.writeFileSync(path.join(models, name), `-- ${name}`);
    fs.writeFileSync(path.join(models, "ORDER"), `${names.join("\n")}\n`);
  }
  const cfg = () => ({ host: "h", port: 1, db: "d", superUser: "u", superPass: "p", migrationsDir: models });
  const attempted = () => db.__pg.log.filter((sql) => sql.startsWith("-- ")).map((sql) => sql.slice(3));

  before(async () => {
    // WHY: firstrun.mjs imports `pg`, which only exists in native-runtime. A copy of the real
    // file beside a stub pg exercises the real code without installing the driver.
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "native-models-"));
    models = path.join(dir, "models");
    fs.mkdirSync(path.join(dir, "native"));
    fs.mkdirSync(path.join(dir, "node_modules", "pg"), { recursive: true });
    fs.copyFileSync(path.join(NATIVE, "firstrun.mjs"), path.join(dir, "native", "firstrun.mjs"));
    fs.writeFileSync(path.join(dir, "node_modules", "pg", "package.json"), '{"name":"pg","main":"index.js"}');
    fs.writeFileSync(
      path.join(dir, "node_modules", "pg", "index.js"),
      `class Client {
         async connect() { globalThis.__pg.events.push("connect"); }
         async query(sql) {
           const s = globalThis.__pg;
           s.log.push(sql);
           if (sql.startsWith("SELECT filename, sha256")) return { rows: s.ledger };
           const blocked = s.needs[sql.slice(3)];
           if (blocked && !s.log.some((q) => q === "-- " + blocked)) throw new Error("missing " + blocked);
           if (s.broken.has(sql.slice(3))) throw new Error("syntax error\\nLINE 1");
           return { rows: [] };
         }
         async end() { globalThis.__pg.events.push("end"); }
       }
       module.exports = { Client };
       module.exports.default = module.exports;`,
    );
    runner = await import(pathToFileURL(path.join(dir, "native", "firstrun.mjs")).href);
  });

  beforeEach(() => {
    db.__pg = { log: [], events: [], ledger: [], needs: {}, broken: new Set() };
  });

  after(() => fs.rmSync(dir, { recursive: true, force: true }));

  it("applies a file met before its dependency in a later pass", async () => {
    writeModels(["a.sql", "b.sql", "osionos-service-role-only-migration.sql"]);
    db.__pg.needs["a.sql"] = "b.sql";
    await runner.applyPostGoTrueMigrations(cfg());
    assert.deepEqual(attempted(), ["a.sql", "b.sql", "osionos-service-role-only-migration.sql", "a.sql", "osionos-service-role-only-migration.sql"]);
    assert.deepEqual(db.__pg.events, ["connect", "end"]);
  });

  it("skips seeds and the psql-only newsletter file, and what the ledger already holds", async () => {
    writeModels(["seeds.sql", "newsletter-optin-migration.sql", "done.sql", "new.sql", "osionos-service-role-only-migration.sql"]);
    db.__pg.ledger = [
      { filename: "done.sql", sha256: sha("-- done.sql") },
      { filename: "osionos-service-role-only-migration.sql", sha256: sha("-- osionos-service-role-only-migration.sql") },
    ];
    await runner.applyPostGoTrueMigrations(cfg());
    assert.deepEqual(attempted(), ["new.sql", "osionos-service-role-only-migration.sql"]);
  });

  it("re-applies a changed file", async () => {
    writeModels(["edited.sql", "osionos-service-role-only-migration.sql"]);
    db.__pg.ledger = [{ filename: "edited.sql", sha256: sha("an older body") }];
    await runner.applyPostGoTrueMigrations(cfg());
    assert.ok(attempted().includes("edited.sql"));
  });

  it("re-asserts the grants files when a retried file ran after them", async () => {
    const grants = "users-pii-grants-migration.sql";
    const serviceOnly = "osionos-service-role-only-migration.sql";
    writeModels(["late.sql", "dep.sql", serviceOnly, grants]);
    db.__pg.needs["late.sql"] = "dep.sql";
    await runner.applyPostGoTrueMigrations(cfg());
    assert.deepEqual(attempted(), ["late.sql", "dep.sql", serviceOnly, grants, "late.sql", grants, serviceOnly, serviceOnly]);
  });

  it("stops the boot naming each file that never applies, and closes the connection", async () => {
    writeModels(["good.sql", "bad.sql", "osionos-service-role-only-migration.sql"]);
    db.__pg.broken.add("bad.sql");
    await assert.rejects(runner.applyPostGoTrueMigrations(cfg()), /models that never apply: bad\.sql: syntax error$/);
    assert.deepEqual(db.__pg.events, ["connect", "end"]);
  });

  it("ensureSecrets: a fresh install gets every secret, mode 0600", () => {
    const data = fs.mkdtempSync(path.join(dir, "secrets-"));
    const secrets = runner.ensureSecrets(data);
    for (const key of ["jwtSecret", "authenticatorPassword", "appSessionSecret", "bridgeSharedSecret", "serviceRoleKey", "anonKey", "machineSigningKey"]) assert.ok(secrets[key], key);
    assert.equal(Buffer.from(secrets.machineSigningKey, "base64url").length, 32);
    assertOwnerOnly(path.join(data, "secrets.json"));
  });

  it("ensureSecrets: an older file gains only the missing secrets and keeps every value", () => {
    const data = fs.mkdtempSync(path.join(dir, "secrets-"));
    const old = { jwtSecret: "j", authenticatorPassword: "a", appSessionSecret: "s", bridgeSharedSecret: "b", serviceRoleKey: "sr", anonKey: "an" };
    fs.writeFileSync(path.join(data, "secrets.json"), JSON.stringify(old), { mode: 0o600 });
    const secrets = runner.ensureSecrets(data);
    assert.deepEqual({ ...secrets, machineSigningKey: undefined, routerKey: undefined }, { ...old, machineSigningKey: undefined, routerKey: undefined });
    assert.ok(secrets.machineSigningKey);
    assert.match(secrets.routerKey, /^[0-9a-f]{64}$/);
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(data, "secrets.json"), "utf8")), secrets);
  });

  it("ensureSecrets: a complete file is read, never rewritten", () => {
    const data = fs.mkdtempSync(path.join(dir, "secrets-"));
    const first = runner.ensureSecrets(data);
    const before = fs.statSync(path.join(data, "secrets.json")).mtimeMs;
    assert.deepEqual(runner.ensureSecrets(data), first);
    assert.equal(fs.statSync(path.join(data, "secrets.json")).mtimeMs, before);
  });

  it("backs up an existing database before migrating it, never a fresh one or an idle one", async () => {
    writeModels(["new.sql", "osionos-service-role-only-migration.sql"]);
    const calls = [];
    const beforeMigrate = async (pending) => calls.push(pending);
    await runner.applyPostGoTrueMigrations({ ...cfg(), beforeMigrate });
    assert.deepEqual(calls, [], "fresh database: empty ledger");
    db.__pg.ledger = [{ filename: "old.sql", sha256: "x" }];
    await runner.applyPostGoTrueMigrations({ ...cfg(), beforeMigrate });
    assert.deepEqual(calls, [["new.sql", "osionos-service-role-only-migration.sql"]]);
    db.__pg.ledger = ["new.sql", "osionos-service-role-only-migration.sql"].map((f) => ({ filename: f, sha256: sha(`-- ${f}`) }));
    await runner.applyPostGoTrueMigrations({ ...cfg(), beforeMigrate });
    assert.equal(calls.length, 1, "nothing pending: no backup");
  });

  it("strips CONCURRENTLY so an index file can run in its transaction", async () => {
    const applied = await runner.applyUntilStable(
      { query: async (sql) => { db.__pg.log.push(sql); return { rows: [] }; } },
      ["idx.sql"],
      () => "CREATE INDEX CONCURRENTLY IF NOT EXISTS i ON t (c);",
    );
    assert.deepEqual(applied, ["idx.sql"]);
    assert.ok(db.__pg.log.includes("CREATE INDEX  IF NOT EXISTS i ON t (c);"));
  });
});

describe("supervisor wiring", () => {
  const supervisor = fs.readFileSync(path.join(NATIVE, "supervisor.mjs"), "utf8");
  const build = fs.readFileSync(path.join(__dirname, "..", "build-native.sh"), "utf8");

  it("applies the models after gotrue is healthy and before postgrest starts", () => {
    const gotrueReady = supervisor.indexOf('waitUntil(run, "gotrue"');
    const apply = supervisor.indexOf("await applyPostGoTrueMigrations(");
    const postgrest = supervisor.indexOf('spawnChild(run, "postgrest"');
    assert.ok(gotrueReady > 0 && apply > gotrueReady && postgrest > apply, `order ${gotrueReady} < ${apply} < ${postgrest}`);
  });

  it("bundles grobase migrations, the shared model order and pgvector", () => {
    assert.match(build, /scripts\/apply-models\.sh order/);
    assert.match(build, /apps\/grobase\/scripts\/migrations\/postgresql/);
    assert.match(build, /vector\.so/);
  });

  it("gives every child a log file instead of discarding its output", () => {
    assert.ok(!supervisor.includes('stdio: "ignore"'));
  });
});
