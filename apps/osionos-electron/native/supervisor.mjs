// ===========================================================================
// osionos NATIVE edition — process supervisor (no Docker), groot ADR 0091.
//
// Boots the lean backend as native child processes on loopback, in order, with
// a health gate between each, then hands the bridge URL to the Electron window:
//
//   embedded postgres ──▶ firstRun (roles + secrets) ──▶ gotrue ──▶ models
//     ──▶ PostgREST ──▶ data-plane router ──▶ restProxy (/rest/v1, /auth/v1, /query/v1)
//     ──▶ auth-gateway ──▶ bridge
//
// One owner per install: every listener binds 127.0.0.1, signup closes once the
// owner exists, and a port someone else already holds stops the boot (a squatter
// on the bridge port would otherwise receive the owner's password). Pure Node.
// ===========================================================================
import { spawn, spawnSync } from "node:child_process";
import { chmodSync, closeSync, existsSync, mkdirSync, openSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { join } from "node:path";
import { firstRun, importDump, applyPostGoTrueMigrations, syncMountLinks } from "./firstrun.mjs";
import { createDataFacade } from "./dataFacade.mjs";
import { startRestProxy } from "./restProxy.mjs";
import { assertSameMajor, backup, lastBackupAgeMs, serverMajor } from "./backup.mjs";

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const LOOPBACK = "127.0.0.1";
const DAY_MS = 24 * 60 * 60 * 1000;

// The only parent variables a child sees; every secret a child needs is passed explicitly.
const INHERITED_ENV = ["PATH", "HOME", "LANG", "LC_ALL", "TZ", "TMPDIR", "SYSTEMROOT", "WINDIR"];
export function childEnv(own, parent = process.env) {
  const env = {};
  for (const name of INHERITED_ENV) if (parent[name] !== undefined) env[name] = parent[name];
  return { ...env, ...own };
}

// Resolves when the port is free on loopback; rejects naming it when anything holds it.
export function assertPortFree(name, port) {
  return new Promise((resolve, reject) => {
    const probe = createServer();
    probe.once("error", (err) => reject(new Error(err.code === "EADDRINUSE"
      ? `port ${port} (${name}) is already in use: another ASAP Local or another program holds it`
      : `port ${port} (${name}) cannot be bound: ${err.message}`)));
    probe.listen(port, LOOPBACK, () => probe.close(resolve));
  });
}

// Each child appends stdout+stderr to <dataDir>/logs/<name>.log (dir 0700, file 0600).
// Caveat: no rotation and no redaction; a child that prints a secret writes it to its log.
function openLog(dataDir, name) {
  const dir = join(dataDir, "logs");
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  return openSync(join(dir, `${name}.log`), "a", 0o600);
}

function spawnChild(run, name, command, args, { env, cwd } = {}) {
  const log = openLog(run.dataDir, name);
  let child;
  try {
    child = spawn(command, args, { cwd, env: childEnv(env), stdio: ["ignore", log, log] });
  } finally {
    closeSync(log);
  }
  child.on("exit", (code, signal) => {
    if (run.stopping || run.replaced.has(child)) return;
    run.failure ??= `${name} exited (${signal ?? `code ${code}`}); see ${join(run.dataDir, "logs", `${name}.log`)}`;
    for (const listener of run.exitListeners) listener(run.failure);
  });
  run.children.push({ name, child });
  return child;
}

// Poll until ready; a child that already died fails the wait at once, naming its log.
async function waitUntil(run, label, fn, { tries = 60, delayMs = 500 } = {}) {
  for (let i = 0; i < tries; i++) {
    if (run.failure) throw new Error(`[supervisor] ${run.failure}`);
    try { if (await fn()) return; } catch { /* not ready yet */ }
    await sleep(delayMs);
  }
  throw new Error(`[supervisor] timed out waiting for ${label}; see ${join(run.dataDir, "logs")}`);
}

async function httpOk(url, init) {
  try { return (await fetch(url, init)).status < 500; } catch { return false; }
}

// The data directory holds the database, secrets and logs: owner-only, created or tightened.
function ensureOwnerOnlyDir(dir) {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  chmodSync(dir, 0o700);
}

// ---- Postgres: initdb on first launch, then run on loopback --------------
function ensurePgData({ bin, dataDir, superPass }) {
  const pgdata = join(dataDir, "pgdata");
  if (existsSync(join(pgdata, "PG_VERSION"))) return pgdata;
  const pwFile = join(dataDir, ".pgpw");
  writeFileSync(pwFile, superPass, { mode: 0o600 });
  try {
    const r = spawnSync(bin.initdb, ["-D", pgdata, "-U", "postgres", "--auth-host=scram-sha-256", "--auth-local=trust", `--pwfile=${pwFile}`], { encoding: "utf8" });
    if (r.status !== 0) throw new Error(`initdb failed: ${r.stderr || r.stdout}`);
  } finally {
    rmSync(pwFile, { force: true });
  }
  return pgdata;
}

// ---- the suite -----------------------------------------------------------
export async function startSuite(opts) {
  const { bin, dataDir, ports, superPass, migrationsDir, appUrl } = opts;
  const run = { dataDir, children: [], exitListeners: [], stopping: false, failure: null, replaced: new Set() };
  // Resolves once every child has exited (SIGKILL after the grace), so a relaunch never finds
  // the old postgres still holding its port or its data directory.
  const stop = ({ graceMs = 10000 } = {}) => {
    run.stopping = true;
    const exits = run.children.reverse().map(({ child }) => new Promise((resolve) => {
      if (typeof child.once !== "function" || child.exitCode !== null || child.signalCode) { try { child.kill("SIGTERM"); } catch { /* gone */ } resolve(); return; }
      const hard = setTimeout(() => { try { child.kill("SIGKILL"); } catch { /* gone */ } }, graceMs);
      child.once("exit", () => { clearTimeout(hard); resolve(); });
      try { child.kill("SIGTERM"); } catch { clearTimeout(hard); resolve(); }
    }));
    return Promise.all(exits);
  };
  const db = { host: LOOPBACK, port: ports.pg, db: "postgres", superUser: "postgres", superPass, migrationsDir, dataDir };
  try {
    for (const [name, port] of Object.entries(ports)) await assertPortFree(name, port);
    ensureOwnerOnlyDir(dataDir);

    // 1. Postgres: loopback only; its unix socket lives in pgdata (0700). A cluster from another
    //    major is refused before anything touches it (ADR 0091 L11).
    assertSameMajor(join(dataDir, "pgdata"), bin.postgres);
    const pgMajor = serverMajor(bin.postgres);
    const pgdata = ensurePgData({ bin, dataDir, superPass });
    spawnChild(run, "postgres", bin.postgres, ["-D", pgdata, "-p", String(ports.pg), "-c", `listen_addresses=${LOOPBACK}`, "-k", pgdata]);

    // 2. Roles + secrets. firstRun's connect-retry is the postgres readiness gate.
    const { secrets, ownerEmail } = await firstRun(db);

    // 3. gotrue: the password authority. Public signup is open only until the owner exists.
    spawnChild(run, "gotrue", bin.gotrue, [], { env: {
      GOTRUE_API_HOST: LOOPBACK, GOTRUE_API_PORT: String(ports.gotrue),
      GOTRUE_DB_DRIVER: "postgres",
      GOTRUE_DB_DATABASE_URL: `postgres://postgres:${superPass}@${LOOPBACK}:${ports.pg}/postgres?search_path=auth`,
      GOTRUE_DB_MIGRATIONS_PATH: bin.gotrueMigrations,
      GOTRUE_JWT_SECRET: secrets.jwtSecret, GOTRUE_JWT_AUD: "authenticated",
      GOTRUE_JWT_DEFAULT_GROUP_NAME: "authenticated", GOTRUE_JWT_EXP: "3600",
      GOTRUE_SITE_URL: appUrl, API_EXTERNAL_URL: `http://${LOOPBACK}:${ports.restProxy}/auth/v1`,
      GOTRUE_MAILER_AUTOCONFIRM: "true", GOTRUE_EXTERNAL_EMAIL_ENABLED: "true",
      GOTRUE_DISABLE_SIGNUP: ownerEmail ? "true" : "false", GOTRUE_LOG_LEVEL: "warn" } });
    await waitUntil(run, "gotrue", () => httpOk(`http://${LOOPBACK}:${ports.gotrue}/health`), { tries: 90 });

    // 4. auth.users now exists: grobase migrations + groot models, then a one-time import.
    //    Backups (ADR 0091 L10/L12): before migrating an existing database, and daily.
    const takeBackup = (reason) => backup({ clientBin: bin.pgClient, socketDir: pgdata, port: ports.pg, dataDir, pgMajor, reason });
    await applyPostGoTrueMigrations({ ...db, beforeMigrate: () => takeBackup("pre-migration") });
    if (lastBackupAgeMs(dataDir) > DAY_MS) await takeBackup("daily");
    if (await importDump(db)) console.log("[supervisor] imported account + data dump");

    // 5. PostgREST (connects as authenticator; JWT-gated).
    spawnChild(run, "postgrest", bin.postgrest, [], { env: {
      PGRST_DB_URI: `postgres://authenticator:${secrets.authenticatorPassword}@${LOOPBACK}:${ports.pg}/postgres`,
      PGRST_DB_SCHEMAS: "public", PGRST_DB_ANON_ROLE: "anon",
      PGRST_JWT_SECRET: secrets.jwtSecret, PGRST_SERVER_HOST: LOOPBACK, PGRST_SERVER_PORT: String(ports.postgrest) } });
    await waitUntil(run, "postgrest", () => httpOk(`http://${LOOPBACK}:${ports.postgrest}/osionos_workspaces`, { headers: { Authorization: "Bearer probe" } }));

    // 6. The data-plane router (ADR 0091 L17–L20): dials only the databases the owner attached.
    //    Their DSNs reach this child's env alone; it is restarted when the list changes.
    let mounts = opts.mounts ?? [];
    const routerUrl = `http://${LOOPBACK}:${ports.router}`;
    const startRouter = () => {
      const child = spawnChild(run, "router", bin.router, [], { env: {
        DATA_PLANE_ROUTER_HOST: LOOPBACK, DATA_PLANE_ROUTER_PORT: String(ports.router),
        NANO_DATA_DIR: join(dataDir, "router"), NANO_ADMIN_KEY: secrets.routerKey,
        // tenant_owned: the owner's own tables as they are, no owner_id injected or filtered.
        NANO_MOUNTS: JSON.stringify(Object.fromEntries(mounts.map((m) => [m.id, { engine: m.engine, dsn: m.dsn, isolation: "tenant_owned" }]))),
        RUST_LOG: "warn" } });
      return waitUntil(run, "router", () => httpOk(`${routerUrl}/v1/health`)).then(() => child);
    };
    let router = await startRouter();
    await syncMountLinks(db, mounts);

    // 7. Kong's path conventions for the gateway and bridge: /rest/v1, /auth/v1, /query/v1.
    const facade = createDataFacade({ routerUrl, key: secrets.routerKey, mounts: () => mounts });
    const proxy = await startRestProxy({ listenPort: ports.restProxy, routes: [
      { prefix: "/rest/v1", target: `http://${LOOPBACK}:${ports.postgrest}` },
      { prefix: "/auth/v1", target: `http://${LOOPBACK}:${ports.gotrue}` },
      { prefix: "/query/v1", handler: facade },
    ] });
    run.children.push({ name: "rest-proxy", child: { kill: () => proxy.close() } });

    // 8. auth-gateway: no Redis (bounded in-memory store). Once the owner exists the
    //    signup allowlist is exactly the owner, which also stops admin-API account creation.
    spawnChild(run, "auth-gateway", bin.node, [realpathSync(bin.gatewayScript)], { cwd: bin.gatewayDir, env: { ...(bin.nodeEnv || {}),
      AUTH_GATEWAY_HOST: LOOPBACK, AUTH_GATEWAY_PORT: String(ports.gateway),
      PUBLIC_BAAS_URL: `http://${LOOPBACK}:${ports.restProxy}`,
      PUBLIC_BAAS_ANON_KEY: secrets.anonKey, SERVICE_ROLE_KEY: secrets.serviceRoleKey,
      TURNSTILE_BYPASS_LOCAL: "true", AUTH_REQUIRE_EMAIL_VERIFICATION: "false",
      ...(ownerEmail ? { AUTH_SIGNUP_ALLOWLIST: ownerEmail } : {}),
      OSIONOS_BRIDGE_URL: `http://${LOOPBACK}:${ports.bridge}/api/auth/bridge/session`,
      OSIONOS_BRIDGE_SHARED_SECRET: secrets.bridgeSharedSecret,
      OSIONOS_APP_SESSION_SECRET: secrets.appSessionSecret,
      PUBLIC_OSIONOS_APP_URL: appUrl, REDIS_URL: "" } });
    await waitUntil(run, "auth-gateway", () => httpOk(`http://${LOOPBACK}:${ports.gateway}/`));

    // 9. bridge: what the renderer talks to. Strict origin = only appUrl, loopback Host only.
    //    Real paths: the bridge starts only when argv[1] equals its resolved module URL, so a
    //    script reached through a symlinked install would import, do nothing and exit 0.
    spawnChild(run, "bridge", bin.node, [realpathSync(bin.bridgeScript)], { env: { ...(bin.nodeEnv || {}),
      OSIONOS_BRIDGE_HOST: LOOPBACK, OSIONOS_BRIDGE_PORT: String(ports.bridge), OSIONOS_BRIDGE_STRICT_ORIGIN: "1",
      OSIONOS_BAAS_URL: `http://${LOOPBACK}:${ports.restProxy}`,
      AUTH_GATEWAY_URL: `http://${LOOPBACK}:${ports.gateway}`,
      OSIONOS_BRIDGE_PERSISTENCE: "baas",
      SERVICE_ROLE_KEY: secrets.serviceRoleKey, PUBLIC_BAAS_ANON_KEY: secrets.anonKey,
      // Signs the per-request account-plane token PostgREST verifies (bridge-pg.mjs asUser).
      JWT_SECRET: secrets.jwtSecret,
      // The owner's computers pair with this bridge (ADR 0037); its loopback origin is the issuer.
      OSIONOS_MACHINE_SIGNING_KEY: secrets.machineSigningKey, OSIONOS_BRIDGE_PUBLIC_ORIGIN: `http://${LOOPBACK}:${ports.bridge}`,
      OSIONOS_APP_SESSION_SECRET: secrets.appSessionSecret, OSIONOS_BRIDGE_SHARED_SECRET: secrets.bridgeSharedSecret,
      OSIONOS_APP_URL: appUrl, OSIONOS_ALLOWED_ORIGIN: appUrl,
      OSIONOS_QUERY_ROUTER_URL: `http://${LOOPBACK}:${ports.restProxy}/query/v1`,
      OSIONOS_TENANT_MOUNTS_URL: `http://${LOOPBACK}:${ports.restProxy}/query/v1/mounts`,
      OSIONOS_BAAS_API_KEY: secrets.routerKey } });
    await waitUntil(run, "bridge", () => httpOk(`http://${LOOPBACK}:${ports.bridge}/api/auth/bridge/health`));

    // Replaces the attached databases: the router restarts with the new list, links follow.
    const setMounts = async (next) => {
      const detached = mounts.filter((m) => !next.some((n) => n.id === m.id)).map((m) => m.id);
      run.replaced.add(router);
      if (router.exitCode === null && !router.signalCode) await new Promise((resolve) => { router.once("exit", resolve); router.kill("SIGTERM"); });
      run.children = run.children.filter(({ child }) => child !== router);
      mounts = next;
      // A router that crashed is restarted here; its failure must not fail every later wait.
      if (run.failure?.startsWith("router ")) run.failure = null;
      router = await startRouter();
      await syncMountLinks(db, mounts, detached);
    };

    // Connection test for one attached database: the router introspects it.
    const probeMount = async (id) => {
      const r = await fetch(`${routerUrl}/data/v1/schema`, { method: "POST", signal: AbortSignal.timeout(15000),
        headers: { "Content-Type": "application/json", "X-Baas-Api-Key": secrets.routerKey }, body: JSON.stringify({ dbId: id }) });
      const body = await r.json().catch(() => ({}));
      return r.ok ? { ok: true, tables: (body.tables ?? []).length } : { ok: false, message: String(body.message ?? `status ${r.status}`) };
    };

    return { stop, setMounts, probeMount, ports, bridgeUrl: `http://${LOOPBACK}:${ports.bridge}`, onChildExit: (listener) => run.exitListeners.push(listener) };
  } catch (err) {
    stop();
    throw err;
  }
}

export const DEFAULT_PORTS = { pg: 54329, gotrue: 9998, postgrest: 33001, router: 4011, restProxy: 4010, gateway: 8788, bridge: 4000 };
