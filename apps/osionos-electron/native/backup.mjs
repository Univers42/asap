// ===========================================================================
// osionos NATIVE edition — logical backups of the owner's only copy of their data
// (groot ADR 0091 L10–L12).
//
// A backup is `pg_dump -Fc` over the cluster's unix socket plus a sidecar that
// records the PostgreSQL major and the roles (pg_dump does not carry roles). A
// copy of pgdata would only restore on the same major; a logical dump restores
// into any later one. Restore targets a FRESH cluster: roles first, then
// pg_restore. Pure Node + the bundled pg client and pg_dump/pg_restore.
// ===========================================================================
import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import pg from "pg";

const DUMP_SUFFIX = ".dump";
const ROLE_SQL = `SELECT r.rolname, r.rolcanlogin, r.rolbypassrls, r.rolinherit, r.rolcreaterole, r.rolcreatedb,
  COALESCE((SELECT array_agg(g.rolname::text ORDER BY g.rolname) FROM pg_auth_members m JOIN pg_roles g ON g.oid = m.roleid WHERE m.member = r.oid), '{}'::text[]) AS member_of
  FROM pg_roles r WHERE r.rolname !~ '^pg_' AND r.rolname <> 'postgres' ORDER BY r.rolname`;

export const backupsDir = (dataDir) => join(dataDir, "backups");

// The cluster's major, as initdb wrote it into pgdata; null when there is no cluster yet.
export function clusterMajor(pgdata) {
  try { return readFileSync(join(pgdata, "PG_VERSION"), "utf8").trim(); } catch { return null; }
}

// The bundled server's major, from `postgres --version` ("postgres (PostgreSQL) 16.4" -> "16").
export function serverMajor(postgresBin) {
  const r = spawnSync(postgresBin, ["--version"], { encoding: "utf8" });
  const match = /\(PostgreSQL\)\s+(\d+)/.exec(r.stdout || "");
  if (!match) throw new Error(`cannot read the bundled PostgreSQL version: ${(r.stderr || r.stdout || "").trim()}`);
  return match[1];
}

// Refuses a cluster written by another major: starting it would fail or, worse, an initdb
// fallback would hide the owner's data. The way across a major is a logical restore.
export function assertSameMajor(pgdata, postgresBin) {
  const have = clusterMajor(pgdata);
  const want = serverMajor(postgresBin);
  if (have && have !== want) {
    throw new Error(`your data was created by PostgreSQL ${have}, and this ASAP bundles PostgreSQL ${want}. `
      + `It is left untouched. Restore a backup from ${backupsDir(join(pgdata, ".."))} into this version, or reinstall the release that matches.`);
  }
}

function listDumps(dataDir) {
  try {
    return readdirSync(backupsDir(dataDir)).filter((f) => f.endsWith(DUMP_SUFFIX)).sort();
  } catch { return []; }
}

// Milliseconds since the newest backup finished, or Infinity when there is none.
export function lastBackupAgeMs(dataDir, nowMs = Date.now()) {
  const dumps = listDumps(dataDir);
  if (dumps.length === 0) return Infinity;
  return nowMs - statSync(join(backupsDir(dataDir), dumps.at(-1))).mtimeMs;
}

function run(bin, args, what) {
  const r = spawnSync(bin, args, { encoding: "utf8" });
  if (r.status !== 0) throw new Error(`${what} failed (${r.signal ?? `code ${r.status}`}): ${(r.stderr || r.stdout || "").trim().slice(0, 600)}`);
}

// One backup: dump to .partial, then sidecar, then rename, so a crash never leaves a dump that
// looks complete. Keeps the newest `keep`. Returns the dump's path.
export async function backup({ clientBin, socketDir, port, dataDir, pgMajor, reason, keep = 5, now = new Date() }) {
  const dir = backupsDir(dataDir);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const name = `asap-${now.toISOString().replace(/[:.]/g, "-")}-${reason}`;
  const partial = join(dir, `${name}${DUMP_SUFFIX}.partial`);
  run(join(clientBin, "pg_dump"), ["-Fc", "-h", socketDir, "-p", String(port), "-U", "postgres", "-d", "postgres", "-f", partial], "pg_dump");
  const client = new pg.Client({ host: socketDir, port, user: "postgres", database: "postgres" });
  await client.connect();
  try {
    const { rows } = await client.query(ROLE_SQL);
    writeFileSync(join(dir, `${name}.json`), JSON.stringify({ pgMajor, reason, createdAt: now.toISOString(), roles: rows }, null, 2), { mode: 0o600 });
  } finally {
    await client.end();
  }
  renameSync(partial, join(dir, `${name}${DUMP_SUFFIX}`));
  for (const old of listDumps(dataDir).slice(0, -keep)) {
    rmSync(join(dir, old), { force: true });
    rmSync(join(dir, old.replace(DUMP_SUFFIX, ".json")), { force: true });
  }
  return join(dir, `${name}${DUMP_SUFFIX}`);
}

const quoteIdent = (name) => `"${String(name).replace(/"/g, '""')}"`;

// The DO block that recreates one recorded role (or tightens an existing one) and its grants.
export function roleSql(role) {
  const flags = [
    role.rolcanlogin ? "LOGIN" : "NOLOGIN", role.rolbypassrls ? "BYPASSRLS" : "NOBYPASSRLS",
    role.rolinherit ? "INHERIT" : "NOINHERIT", role.rolcreaterole ? "CREATEROLE" : "NOCREATEROLE",
    role.rolcreatedb ? "CREATEDB" : "NOCREATEDB",
  ].join(" ");
  const id = quoteIdent(role.rolname);
  const literal = `'${String(role.rolname).replace(/'/g, "''")}'`;
  return `DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = ${literal}) THEN CREATE ROLE ${id} ${flags}; `
    + `ELSE ALTER ROLE ${id} ${flags}; END IF; END $$;`;
}

// Restore a backup into a FRESH, running cluster (no osionos schema yet): roles, memberships,
// then pg_restore. Refuses a dump from another major only when it is newer than the server.
export async function restoreInto({ clientBin, socketDir, port, dumpPath, serverPgMajor }) {
  const meta = JSON.parse(readFileSync(dumpPath.replace(DUMP_SUFFIX, ".json"), "utf8"));
  if (Number(meta.pgMajor) > Number(serverPgMajor)) throw new Error(`backup from PostgreSQL ${meta.pgMajor} cannot restore into ${serverPgMajor}`);
  const client = new pg.Client({ host: socketDir, port, user: "postgres", database: "postgres" });
  await client.connect();
  try {
    for (const role of meta.roles) await client.query(roleSql(role));
    for (const role of meta.roles) {
      for (const group of role.member_of) await client.query(`GRANT ${quoteIdent(group)} TO ${quoteIdent(role.rolname)}`);
    }
  } finally {
    await client.end();
  }
  run(join(clientBin, "pg_restore"), ["--exit-on-error", "-h", socketDir, "-p", String(port), "-U", "postgres", "-d", "postgres", dumpPath], "pg_restore");
  return meta;
}
