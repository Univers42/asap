// ASAP Local data safety against the real bundled binaries (groot ADR 0091 L10, L13):
//  1. boot the native suite, sign an owner up, add rows; back up with the bundled pg_dump;
//     restore into a FRESH cluster; every table's row count and content hash must match.
//  2. SIGKILL the postmaster 20 times under write load: each restart comes up clean and every
//     acknowledged insert is present.
// Usage: node apps/osionos-electron/test/smoke/native-backup.mjs   (after build-native.sh)
// Caveat: content hashes compare row text in a sorted order, so they prove equal data, not equal
// physical layout; the crash leg kills the postmaster only (backends die with it), not the host.
import { spawn, spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const EL = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const RT = process.env.NATIVE_RUNTIME || join(EL, "native-runtime");
const pg = createRequire(join(RT, "native", "x.js"))("pg");
const { startSuite } = await import(pathToFileURL(join(RT, "native", "supervisor.mjs")).href);
const { backup, restoreInto, serverMajor } = await import(pathToFileURL(join(RT, "native", "backup.mjs")).href);
const WORK = mkdtempSync(join(process.env.NATIVE_BACKUP_WORK || tmpdir(), "asap-backup-"));
const PGBIN = join(RT, "pgsql", "bin");
const bin = {
  node: process.execPath, initdb: join(PGBIN, "initdb"), postgres: join(PGBIN, "postgres"), pgClient: join(RT, "pgclient", "bin"),
  postgrest: join(RT, "bin", "postgrest"), gotrue: join(RT, "bin", "gotrue"), gotrueMigrations: join(RT, "gotrue-migrations"),
  gatewayDir: join(RT, "gateway"), gatewayScript: join(RT, "gateway", "scripts", "auth-gateway.mjs"), bridgeScript: join(RT, "bridge", "bridge-api.mjs"),
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let failed = false;
const verdict = (ok, name, evidence) => { if (!ok) failed = true; console.log(`${ok ? "PASS" : "FAIL"} ${name} — ${evidence}`); };

const freePort = () => new Promise((resolve) => { const s = createServer(); s.listen(0, "127.0.0.1", () => { const { port } = s.address(); s.close(() => resolve(port)); }); });

async function connect(socketDir, port) {
  for (let i = 0; i < 80; i++) {
    const c = new pg.Client({ host: socketDir, port, user: "postgres", database: "postgres" });
    try { await c.connect(); return c; } catch { await sleep(250); }
  }
  throw new Error(`postgres on ${socketDir}:${port} never accepted a connection`);
}

function startPostgres(pgdata, port) {
  return spawn(bin.postgres, ["-D", pgdata, "-p", String(port), "-c", "listen_addresses=", "-k", pgdata], { stdio: "ignore" });
}

const stopped = (child) => new Promise((resolve) => { if (child.exitCode !== null || child.signalCode) resolve(); else child.once("exit", resolve); });

// Every user table's row count and content hash, keyed schema.table.
async function fingerprint(client) {
  const { rows: tables } = await client.query(`SELECT quote_ident(table_schema) || '.' || quote_ident(table_name) AS t FROM information_schema.tables
    WHERE table_type = 'BASE TABLE' AND table_schema NOT IN ('pg_catalog', 'information_schema') ORDER BY 1`);
  const out = {};
  for (const { t } of tables) {
    const { rows } = await client.query(`SELECT count(*)::int AS n, md5(coalesce(string_agg(x::text, '|' ORDER BY x::text), '')) AS h FROM ${t} x`);
    out[t] = `${rows[0].n}:${rows[0].h}`;
  }
  return out;
}

// ---- 1. backup -> fresh cluster -> identical data ------------------------
const ports = { pg: await freePort(), gotrue: await freePort(), postgrest: await freePort(), restProxy: await freePort(), gateway: await freePort(), bridge: await freePort() };
const A = join(WORK, "a");
const suite = await startSuite({ bin, dataDir: A, ports, superPass: "rt-" + Date.now(), migrationsDir: join(RT, "models"), appUrl: "app://osionos" });
const reg = await fetch(`${suite.bridgeUrl}/api/auth/register`, { method: "POST", headers: { "content-type": "application/json", origin: "app://osionos" }, body: JSON.stringify({ email: `rt${Date.now()}@gmail.com`, password: "Roundtrip123!x", username: "roundtrip" }) });
verdict(reg.status === 200, "owner-signup", String(reg.status));
const a = await connect(join(A, "pgdata"), ports.pg);
await a.query("CREATE TABLE public.roundtrip_probe (id bigserial PRIMARY KEY, body text, at timestamptz DEFAULT now(), v vector(3))");
await a.query("INSERT INTO public.roundtrip_probe (body, v) SELECT md5(g::text), ARRAY[g, g * 2, g * 3]::vector FROM generate_series(1, 20000) g");
const before = await fingerprint(a);
await a.end();
const pgMajor = serverMajor(bin.postgres);
const dump = await backup({ clientBin: bin.pgClient, socketDir: join(A, "pgdata"), port: ports.pg, dataDir: A, pgMajor, reason: "roundtrip" });
suite.stop();
await sleep(2000);

const B = join(WORK, "b", "pgdata");
const init = spawnSync(bin.initdb, ["-D", B, "-U", "postgres", "--auth-local=trust", "--auth-host=reject"], { encoding: "utf8" });
if (init.status !== 0) throw new Error(`initdb B failed: ${init.stderr}`);
const portB = await freePort();
const pgB = startPostgres(B, portB);
await connect(B, portB).then((c) => c.end());
await restoreInto({ clientBin: bin.pgClient, socketDir: B, port: portB, dumpPath: dump, serverPgMajor: pgMajor });
const b = await connect(B, portB);
const after = await fingerprint(b);
await b.end();
const tables = Object.keys(before);
const differ = tables.filter((t) => before[t] !== after[t]).concat(Object.keys(after).filter((t) => !(t in before)));
verdict(differ.length === 0 && tables.length > 100, "restore-identical", `${tables.length} tables, ${differ.length} differ${differ.length ? ": " + differ.slice(0, 5).join(", ") : ""}; probe ${before["public.roundtrip_probe"]}`);
pgB.kill("SIGTERM");
await stopped(pgB);

// ---- 2. 20 SIGKILLs under write load -------------------------------------
const C = join(WORK, "c", "pgdata");
spawnSync(bin.initdb, ["-D", C, "-U", "postgres", "--auth-local=trust", "--auth-host=reject"], { encoding: "utf8" });
const portC = await freePort();
let acked = 0;
let cleanRestarts = 0;
let lost = 0;
for (let round = 1; round <= 20; round++) {
  const pgC = startPostgres(C, portC);
  const c = await connect(C, portC);
  if (round === 1) await c.query("CREATE TABLE crash_probe (id bigint PRIMARY KEY)");
  const { rows } = await c.query("SELECT count(*)::bigint AS n, coalesce(max(id), 0)::bigint AS m FROM crash_probe");
  if (Number(rows[0].m) >= acked && Number(rows[0].n) >= acked) cleanRestarts++; else lost += acked - Number(rows[0].n);
  let writing = true;
  const writer = (async () => {
    let next = Number(rows[0].m);
    while (writing) {
      try { await c.query("INSERT INTO crash_probe (id) VALUES ($1)", [next + 1]); next += 1; acked = next; } catch { return; }
    }
  })();
  await sleep(150 + Math.floor(Math.random() * 450));
  pgC.kill("SIGKILL");
  writing = false;
  await writer;
  await c.end().catch(() => {});
  await stopped(pgC);
  spawnSync("sh", ["-c", `pkill -9 -f -- '-D ${C}' || true`]);
  await sleep(300);
}
const pgFinal = startPostgres(C, portC);
const cf = await connect(C, portC);
const { rows: fin } = await cf.query("SELECT count(*)::bigint AS n FROM crash_probe");
await cf.end();
pgFinal.kill("SIGTERM");
await stopped(pgFinal);
verdict(cleanRestarts === 20 && lost === 0 && Number(fin[0].n) >= acked, "sigkill-x20", `${cleanRestarts}/20 clean restarts, ${acked} acknowledged inserts, ${fin[0].n} present, ${lost} lost`);

if (!process.env.NATIVE_BACKUP_KEEP) rmSync(WORK, { recursive: true, force: true });
process.exit(failed ? 1 : 0);
