// ===========================================================================
// osionos NATIVE edition — first-run database bootstrap.
//
// Applies bootstrap.sql + the osionos migrations (PoC-validated order) to the
// freshly-initialised embedded Postgres, sets the authenticator password, and
// generates + persists the local secrets. Idempotent.
//
// Uses the pure-JS `pg` client (NOT psql/pg_isready) — the bundled
// embedded-postgres (zonky) ships only initdb/pg_ctl/postgres, no client tools.
// `pg` is bundled under native-runtime/node_modules. The connect-retry doubles
// as the postgres readiness gate.
// ===========================================================================
import pg from "pg";
import { randomBytes, createHmac, createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync, renameSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { tmpdir } from "node:os";

const HERE = dirname(fileURLToPath(import.meta.url));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// The schema is grobase 001_initial_schema.sql plus every groot model, in the order
// build-native.sh writes to <migrationsDir>/ORDER from `scripts/apply-models.sh order`
// (one order for hosted and local). The ledger is the same table apply-models.sh keeps.
const SERVICE_ROLE_ONLY = "osionos-service-role-only-migration.sql";
const GRANTS_LAST = "users-pii-grants-migration.sql";
// Never run locally:
// - seeds.sql: demo rows.
// - user.sql, gdpr-migration.sql, rls-hardening-migration.sql: the older integer-id users model;
//   grobase's uuid public.users replaces it and nothing the bridge or gateway calls lives there.
// - newsletter-optin-migration.sql: psql-only (\gset/\if). The gateway's newsletter routes
//   therefore have no functions locally, which a one-owner install does not need.
const SKIP = new Set([
  "seeds.sql", "user.sql", "gdpr-migration.sql", "rls-hardening-migration.sql", "newsletter-optin-migration.sql",
]);
const LEDGER_SQL = `CREATE TABLE IF NOT EXISTS public.osionos_model_migrations (
  filename text PRIMARY KEY, sha256 text NOT NULL, applied_at timestamptz NOT NULL DEFAULT now());
ALTER TABLE public.osionos_model_migrations ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.osionos_model_migrations FROM anon, authenticated;`;

function signJwt(payload, secret) {
  const enc = (o) => Buffer.from(JSON.stringify(o)).toString("base64url");
  const data = `${enc({ alg: "HS256", typ: "JWT" })}.${enc({ ...payload, iat: Math.floor(Date.now() / 1000) })}`;
  return `${data}.${createHmac("sha256", secret).update(data).digest("base64url")}`;
}

// Load the persisted secrets, or generate + write them (mode 600) on first run.
// A secret added in a later release is generated into an existing secrets.json; one that is
// already there is never rotated (the database and every child depend on the old values).
export function ensureSecrets(dataDir) {
  const file = join(dataDir, "secrets.json");
  const stored = existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : {};
  const jwtSecret = stored.jwtSecret ?? randomBytes(48).toString("hex");
  const secrets = {
    jwtSecret,
    authenticatorPassword: randomBytes(24).toString("hex"),
    appSessionSecret: randomBytes(32).toString("hex"),
    bridgeSharedSecret: randomBytes(32).toString("hex"),
    serviceRoleKey: signJwt({ role: "service_role" }, jwtSecret),
    anonKey: signJwt({ role: "anon" }, jwtSecret),
    machineSigningKey: randomBytes(32).toString("base64url"),
    // The bridge presents it to the /query/v1 facade, which presents it to the router.
    routerKey: randomBytes(32).toString("hex"),
    ...stored,
  };
  if (Object.keys(secrets).length !== Object.keys(stored).length) {
    mkdirSync(dataDir, { recursive: true });
    writeFileSync(file, JSON.stringify(secrets, null, 2), { mode: 0o600 });
  }
  return secrets;
}

// Connect as the superuser, retrying until postgres accepts connections (the
// readiness gate). Throws after the budget.
async function connectWithRetry(cfg, tries = 90, delayMs = 500) {
  let lastErr;
  for (let i = 0; i < tries; i++) {
    const client = new pg.Client({ host: cfg.host, port: cfg.port, user: cfg.superUser, password: cfg.superPass, database: cfg.db });
    try { await client.connect(); return client; }
    catch (e) { lastErr = e; try { await client.end(); } catch { /* */ } await sleep(delayMs); }
  }
  throw new Error(`postgres did not become ready: ${lastErr?.message || "unknown"}`);
}

// The first gotrue account is the install's owner; null until someone signed up. Two
// statements: Postgres resolves auth.users at parse time, so a CASE guard cannot hide it
// before gotrue's first boot creates the table.
async function readOwnerEmail(client) {
  const { rows } = await client.query("SELECT to_regclass('auth.users') IS NOT NULL AS ready");
  if (!rows[0].ready) return null;
  const owner = await client.query("SELECT email FROM auth.users ORDER BY created_at LIMIT 1");
  return owner.rows[0]?.email ?? null;
}

// Bootstrap the roles (idempotent) + (re)assert the authenticator password; return the
// local secrets and the owner. The models need gotrue's auth.users, so they apply later.
export async function firstRun(cfg) {
  const secrets = ensureSecrets(cfg.dataDir);
  const client = await connectWithRetry(cfg);
  try {
    const { rows } = await client.query("SELECT to_regclass('public.osionos_pages') IS NOT NULL AS done");
    await client.query(readFileSync(join(HERE, "bootstrap.sql"), "utf8"));
    await client.query(`ALTER ROLE authenticator LOGIN PASSWORD '${secrets.authenticatorPassword}'`);
    return { secrets, bootstrapped: !rows[0].done, ownerEmail: await readOwnerEmail(client) };
  } finally {
    await client.end();
  }
}

// Links every attached database to every workspace (one owner per install, so every
// workspace is the owner's) and drops the links of detached ones. The bridge only serves a
// database linked to a workspace the caller can read.
// Caveat: a workspace created after the last attach or boot gets its links at the next one.
export async function syncMountLinks(cfg, mounts, detachedIds = []) {
  const client = await connectWithRetry(cfg, 10);
  try {
    if (detachedIds.length) await client.query("DELETE FROM public.osionos_workspace_databases WHERE db_id = ANY($1::text[])", [detachedIds]);
    for (const m of mounts) {
      await client.query(`INSERT INTO public.osionos_workspace_databases (workspace_id, db_id, engine, label)
        SELECT id, $1, $2, $3 FROM public.osionos_workspaces
        ON CONFLICT (workspace_id, db_id) DO UPDATE SET engine = EXCLUDED.engine, label = EXCLUDED.label, updated_at = now()`, [m.id, m.engine, m.label]);
    }
  } finally {
    await client.end();
  }
}

// grobase migrations open with `#` lines that its pg-migrate drops (`sed "/^#/d"`) before psql.
const stripGrobaseHeader = (name, sql) => (name.startsWith("grobase-") ? sql.replace(/^#.*$/gm, "") : sql);

const sha256 = (text) => createHash("sha256").update(text).digest("hex");

// One file in one transaction, recorded in the ledger in that same transaction.
// Caveat: CONCURRENTLY is stripped (it cannot run in a transaction), so an index build on
// an existing install locks its table for the build; one owner's tables make that brief.
async function applyOne(client, name, sql) {
  await client.query("BEGIN");
  try {
    await client.query(sql.replace(/\bCONCURRENTLY\b/gi, ""));
    await client.query(
      "INSERT INTO public.osionos_model_migrations (filename, sha256) VALUES ($1, $2) ON CONFLICT (filename) DO UPDATE SET sha256 = EXCLUDED.sha256, applied_at = now()",
      [name, sha256(sql)],
    );
    await client.query("COMMIT");
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    throw err;
  }
}

// Apply in ORDER, then retry the failures until a pass applies nothing new. The order is
// right for a database that grew file by file; a fresh one meets a few files before
// the ones they need, and a later pass picks them up.
// Caveat: a file that fails for a reason other than order is retried once per pass and
// reported only at the end, with the error from its last attempt.
export async function applyUntilStable(client, files, readSql) {
  const applied = [];
  let pending = files;
  for (;;) {
    const failed = [];
    for (const name of pending) {
      try { await applyOne(client, name, readSql(name)); applied.push(name); }
      catch (err) { failed.push(`${name}: ${String(err.message).split("\n")[0]}`); }
    }
    if (failed.length === 0) return applied;
    if (failed.length === pending.length) throw new Error(`models that never apply: ${failed.join("; ")}`);
    pending = failed.map((line) => line.slice(0, line.indexOf(": ")));
  }
}

// Every boot, AFTER gotrue (the models reference auth.users): apply each model that is new
// or changed since the ledger recorded it. The bridge answers 503 until the session tables
// exist, so a failure here stops the boot instead of serving a half schema.
export async function applyPostGoTrueMigrations(cfg) {
  const client = await connectWithRetry(cfg);
  try {
    const readSql = (name) => stripGrobaseHeader(name, readFileSync(join(cfg.migrationsDir, name), "utf8"));
    const order = readSql("ORDER").split("\n").map((l) => l.trim()).filter((l) => l && !SKIP.has(l));
    await client.query(LEDGER_SQL);
    const { rows } = await client.query("SELECT filename, sha256 FROM public.osionos_model_migrations");
    const recorded = new Map(rows.map((r) => [r.filename, r.sha256]));
    const pending = order.filter((name) => recorded.get(name) !== sha256(readSql(name)));
    // An existing database is backed up before any migration touches it (ADR 0091 L12).
    if (pending.length > 0 && recorded.size > 0 && cfg.beforeMigrate) await cfg.beforeMigrate(pending);
    const applied = await applyUntilStable(client, pending, readSql);
    // A file retried in a later pass ran after the grants files; re-assert both last.
    const grantsAt = applied.indexOf(GRANTS_LAST);
    if (grantsAt !== -1 && grantsAt < applied.length - 1) {
      for (const name of [GRANTS_LAST, SERVICE_ROLE_ONLY]) await applyOne(client, name, readSql(name));
    }
    // Existing installs keep only the grants the service-role-only file leaves.
    await client.query(readSql(SERVICE_ROLE_ONLY));
  } finally {
    await client.end();
  }
}

// One-time data import, run AFTER gotrue (which owns auth.users). If native-migrate.sh
// placed a dump at <dataDir>/import.sql, load it with FK triggers relaxed (order-
// independent), then mark it done so it only runs once. Superuser → bypasses RLS.
export async function importDump(cfg) {
  const file = join(cfg.dataDir, "import.sql");
  if (!existsSync(file)) return false;
  const client = await connectWithRetry(cfg);
  try {
    // Strip psql-only meta-commands (pg_dump 16.4 emits \restrict/\unrestrict) — the
    // pure-JS pg client speaks SQL, not psql backslash commands.
    const sql = readFileSync(file, "utf8").split("\n").filter((l) => !/^\\/.test(l)).join("\n");
    await client.query("SET session_replication_role = replica");
    try {
      await client.query(sql);
      // Some source rows carry an empty aud/role (older gotrue); this edition's gotrue
      // looks users up by aud='authenticated', so normalize imported accounts to match.
      await client.query("UPDATE auth.users SET aud = 'authenticated' WHERE aud IS NULL OR aud = ''");
      await client.query("UPDATE auth.users SET role = 'authenticated' WHERE role IS NULL OR role = ''");
    } finally { await client.query("SET session_replication_role = DEFAULT"); }
    renameSync(file, join(cfg.dataDir, `import-${Date.now()}.done.sql`));
    return true;
  } finally {
    await client.end();
  }
}

// CLI entrypoint (standalone testing).
if (import.meta.url === `file://${process.argv[1]}`) {
  const cfg = {
    host: process.env.PGHOST || "127.0.0.1",
    port: Number(process.env.PGPORT || 5432),
    db: process.env.PGDATABASE || "postgres",
    superUser: process.env.PGSUPERUSER || "postgres",
    superPass: process.env.PGSUPERPASS || "postgres",
    migrationsDir: process.env.OSIONOS_MIGRATIONS_DIR || join(HERE, "..", "..", "..", "models"),

    dataDir: process.env.OSIONOS_DATA_DIR || join(homedir(), ".osio-native"),

  };
  const { bootstrapped } = await firstRun(cfg);
  console.log(`[firstrun] ${bootstrapped ? "bootstrapped schema" : "schema already present"}; secrets in ${cfg.dataDir}/secrets.json`);
  process.exit(0);
}
