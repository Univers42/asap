// The data-plane router as a child of the files edition (groot ADR 0091 L17–L20, ported by the
// F14 ruling D2): it dials only the databases the owner attached, whose DSNs reach this child's
// env alone. It runs only while at least one database is attached, so an edition with none
// listens on no TCP port at all (ADR 0092). Its port and key are new on every launch and are
// never written to disk; it binds 127.0.0.1 and refuses a request without the key.
// Caveat: the port is found by binding :0 and closing it, so another program can take it in
// between; the start then fails with "router did not answer" and the next attach retries.
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { closeSync, mkdirSync, openSync, rmSync, writeSync } from "node:fs";
import { createServer } from "node:net";
import { isAbsolute, join } from "node:path";
import { recordProcess, sweepRecord, watchedCommand } from "./childLifetime.mjs";

const LOOPBACK = "127.0.0.1";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// Caveat: a router that dies more than MAX_REVIVALS times in REVIVAL_WINDOW_MS stays down until
// the next attach or app start, so a database that crashes it on every read cannot spin the CPU.
const MAX_REVIVALS = 3;
const REVIVAL_WINDOW_MS = 60000;

// The only parent variables a child sees; every secret a child needs is passed explicitly.
const INHERITED_ENV = ["PATH", "HOME", "LANG", "LC_ALL", "TZ", "TMPDIR", "SYSTEMROOT", "WINDIR"];
export function childEnv(own, parent = process.env) {
  const env = {};
  for (const name of INHERITED_ENV) if (parent[name] !== undefined) env[name] = parent[name];
  return { ...env, ...own };
}

// The sorted-order cache for huge tables (ruling order-index OI24: off until its measurements pass).
// Its sort spills go beside the router's data, not the system temp directory, which may be memory (OI13).
// Caveat: SQLite reads SQLITE_TMPDIR on Unix only; on Windows the spill stays in the user's temp folder.
export function orderIndexEnv(dataDir, parent = process.env) {
  if (parent.ASAP_ORDER_INDEX !== "1") return {};
  const spill = join(dataDir, "router", "tmp");
  mkdirSync(spill, { recursive: true, mode: 0o700 });
  return { DATA_PLANE_ORDER_INDEX: "1", SQLITE_TMPDIR: spill };
}

function freePort() {
  return new Promise((resolve, reject) => {
    const probe = createServer();
    probe.once("error", reject);
    probe.listen(0, LOOPBACK, () => { const { port } = probe.address(); probe.close(() => resolve(port)); });
  });
}

// WHY: the router installs NANO_ADMIN_KEY only into an EMPTY key store (grobase nano.rs
// NanoState::open), and this launch's key is new, so the store a previous launch left behind made
// every database call answer 401 "invalid api key" from the second launch on (measured on the Mac
// 2026-12-11, CI build 48806405175). The store holds nothing but key digests.
export function forgetStaleKeys(routerDir) {
  for (const suffix of ["", "-wal", "-shm", "-journal"]) rmSync(join(routerDir, `nano_meta.db${suffix}`), { force: true });
}

// WHY: macOS starts an app with a soft limit of 256 open files, and 100 mounts hold more than that
// (ruling offer-no-dead-end ND8/ND10). The shell raises it, writes the result to router.log, then
// execs the router, so the child pid is the router's. A constant, never built from a value:
// the binary reaches it only as $0 (argv[2]), so no character in its path is read as shell.
// Caveat: a hard limit under 4096 leaves the soft one where it was; the log line shows it.
export const ROUTER_SCRIPT = '[ "$(ulimit -Sn)" -lt 4096 ] 2>/dev/null && ulimit -Sn 4096; echo "router fd limit: $(ulimit -Sn)" >&2; exec "$0"';

// [command, args]; Windows has no soft limit to raise and no /bin/sh, so it starts the binary itself.
// An absolute path only: a relative one would be looked up on PATH, and "-x" read as an option.
function routerCommand(binary, platform) {
  if (!isAbsolute(String(binary))) throw new Error("The database router's path must be absolute.");
  return platform === "win32" ? [binary, []] : ["/bin/sh", ["-c", ROUTER_SCRIPT, binary]];
}

export const routerMounts = (mounts) => JSON.stringify(Object.fromEntries(mounts.map((m) => [m.id, { engine: m.engine, dsn: m.dsn, isolation: "tenant_owned" }])));

// binary: the router executable. dataDir: where its key store and log live (owner-only).
// acceptsUnverifiedSqlServer(mounts): whether this start skips SQL Server certificate checks
// (desktop-mounts.js trustsLocalSqlServerCertificate); decided again on every start.
// spawnProcess and platform exist for the tests of the start command (ND12).
export function createRouterChild({ binary, dataDir, key = randomBytes(32).toString("hex"), readyTimeoutMs = 15000, stopGraceMs = 3000, acceptsUnverifiedSqlServer = () => false, spawnProcess = spawn, platform = process.platform }) {
  const watched = watchedCommand(...routerCommand(binary, platform), platform);
  const recordFile = join(dataDir, "children", "router.json");
  let child = null;
  let live = null;
  let url = null;
  let port = null;
  let reviving = null;
  let revivals = [];
  // Record writes and removals run in order, so a removal never overtakes the write before it.
  let ledger = Promise.resolve();
  const note = (step) => (ledger = ledger.then(step).catch((e) => console.error(`[router] process record: ${e?.message ?? e}`)));
  // WHY: a router a SIGKILLed main left holds the same SQLite files, so it goes before a new one starts.
  note(async () => {
    const killed = await sweepRecord(recordFile, { platform });
    if (killed.length > 0) console.error(`[router] stopped the router a previous run left (pid ${killed})`);
  });

  // WHY: the router is built with panic = "abort", so one bad row ended it and every attached
  // database answered 503 until the app was restarted (reproduced 4 times, 2026-12-12).
  function reviveOnExit(spawned, mounts) {
    spawned.once("exit", (code, signal) => {
      if (child !== spawned) return; // stopped on purpose, or already replaced
      child = null;
      url = null;
      const now = Date.now();
      revivals = revivals.filter((at) => now - at < REVIVAL_WINDOW_MS);
      if (revivals.length >= MAX_REVIVALS) { console.error(`[router] exited (${signal ?? `code ${code}`}) ${MAX_REVIVALS + 1} times in a minute; left stopped`); return; }
      revivals.push(now);
      reviving = start(mounts).catch((e) => console.error(`[router] restart failed: ${e.message}`)).finally(() => { reviving = null; });
    });
  }

  // WHY: a router blocked in macOS's TCC open() prompt ignores SIGTERM, leaving an orphan process
  // after quit; SQLite survives SIGKILL by its rollback or WAL journal.
  // Caveat: a write the router was in the middle of is rolled back by SQLite on the next open, not finished.
  async function stop() {
    await reviving;
    const running = child;
    child = null;
    url = null;
    if (!running || running.exitCode !== null || running.signalCode) return;
    await new Promise((resolve) => {
      let timer = null;
      const done = () => { clearTimeout(timer); resolve(); };
      running.once("exit", done);
      timer = setTimeout(() => { running.kill("SIGKILL"); }, stopGraceMs);
      running.kill("SIGTERM");
    });
  }

  function killNow() {
    if (!live || live.exitCode !== null || live.signalCode) return;
    try { live.kill("SIGKILL"); } catch { /* already gone */ }
    rmSync(recordFile, { force: true }); // on quit nothing async runs again
  }

  async function start(mounts) {
    await ledger; // the sweep ends a left-over router before its key store is removed
    mkdirSync(join(dataDir, "logs"), { recursive: true, mode: 0o700 });
    port ??= await freePort();
    forgetStaleKeys(join(dataDir, "router"));
    const log = openSync(join(dataDir, "logs", "router.log"), "a", 0o600);
    const unverified = acceptsUnverifiedSqlServer(mounts);
    let spawned;
    try {
      writeSync(log, `${new Date().toISOString()} router start: SQL Server certificates ${unverified ? "accepted unverified (every SQL Server is on this computer)" : "verified"}\n`);
      spawned = spawnProcess(watched.command, watched.args, { detached: watched.detached, stdio: [watched.stdin, log, log], env: childEnv({
        ...(unverified ? { DATA_PLANE_TLS_INSECURE: "1" } : {}),
        // The owner's SQLite files keep their journal mode and get no side files from a read
        // (ruling sqlite-attach-no-wal SW1; a router without the switch ignores it).
        DATA_PLANE_SQLITE_PRESERVE_JOURNAL: "1",
        // Keyset pages for huge tables (ruling huge-tables HT9: off unless asked; an older router ignores it).
        DATA_PLANE_WINDOW: "1",
        ...orderIndexEnv(dataDir),
        DATA_PLANE_ROUTER_HOST: LOOPBACK, DATA_PLANE_ROUTER_PORT: String(port),
        NANO_DATA_DIR: join(dataDir, "router"), NANO_ADMIN_KEY: key,
        NANO_MOUNTS: routerMounts(mounts), RUST_LOG: "warn" }) });
    } finally { closeSync(log); }
    let failed = null;
    live = spawned;
    note(() => recordProcess(recordFile, spawned.pid, { platform }));
    spawned.once("error", (e) => { failed = e.message; });
    spawned.once("exit", (code, signal) => {
      if (live === spawned) live = null;
      spawned.stdin?.destroy(); // EOF: the watchdog takes the router's group with it
      note(() => rmSync(recordFile, { force: true }));
      failed ??= `exited (${signal ?? `code ${code}`})`;
    });
    const origin = `http://${LOOPBACK}:${port}`;
    for (const deadline = Date.now() + readyTimeoutMs; Date.now() < deadline; await sleep(200)) {
      if (failed) break;
      try { if ((await fetch(`${origin}/v1/health`)).ok) { child = spawned; url = origin; reviveOnExit(spawned, mounts); return; } } catch { /* not up yet */ }
    }
    spawned.kill("SIGKILL");
    port = null;
    throw new Error(`The database router did not answer (${failed ?? "timed out"}); see ${join(dataDir, "logs", "router.log")}.`);
  }

  return {
    key,
    url: () => url,
    port: () => port,
    // The router restarts with exactly these mounts; none at all stops it.
    async setMounts(mounts) {
      await stop();
      if (mounts.length > 0) await start(mounts);
    },
    // Connection test for one attached database: the router introspects it.
    async probeMount(id) {
      if (!url) return { ok: false, message: "The database router is not running." };
      const r = await fetch(`${url}/data/v1/schema`, { method: "POST", signal: AbortSignal.timeout(15000),
        headers: { "Content-Type": "application/json", "X-Baas-Api-Key": key }, body: JSON.stringify({ dbId: id }) });
      const body = await r.json().catch(() => ({}));
      return r.ok ? { ok: true, tables: (body.tables ?? []).length } : { ok: false, message: String(body.message ?? `status ${r.status}`) };
    },
    stop,
    killNow,
  };
}
