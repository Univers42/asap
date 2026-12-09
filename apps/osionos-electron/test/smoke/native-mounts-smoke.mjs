// Attached databases on the real suite (groot ADR 0091 L17–L20), no Electron: boots the
// supervisor from native-runtime/, signs the owner in, attaches a SQLite file and a second
// Postgres (its own cluster, a table already in it), then works both through the bridge
// exactly as the app does: list, schema, DDL, insert, list rows. Detach must cut access.
// Caveat: the attach window's IPC and keychain sealing are covered by unit tests, not here;
// this drives the supervisor's setMounts directly, as that window does.
import { spawn, spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { randomUUID } from "node:crypto";

const RT = "/app/native-runtime";
const OUT = process.env.SMOKE_OUT || "/out";
const DATA = "/tmp/asap-mounts";
const require = createRequire(import.meta.url);
const pg = require(`${RT}/node_modules/pg`);
const { validMount } = require("/app/desktop-mounts.js");
const { startSuite, DEFAULT_PORTS } = await import(`${RT}/native/supervisor.mjs`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const verdicts = [];
const verdict = (ok, name, evidence) => { verdicts.push(`${ok ? "PASS" : "FAIL"} ${name} — ${evidence}`); console.log(verdicts.at(-1)); };

const PGBIN = `${RT}/pgsql/bin`;
const bin = {
  node: process.execPath, initdb: `${PGBIN}/initdb`, postgres: `${PGBIN}/postgres`, pgClient: `${RT}/pgclient/bin`,
  postgrest: `${RT}/bin/postgrest`, gotrue: `${RT}/bin/gotrue`, gotrueMigrations: `${RT}/gotrue-migrations`,
  gatewayDir: `${RT}/gateway`, gatewayScript: `${RT}/gateway/scripts/auth-gateway.mjs`,
  bridgeScript: `${RT}/bridge/bridge-api.mjs`, router: `${RT}/bin/data-plane-router`,
};

// A second Postgres the owner "installed": its own cluster on 55432 with a table and rows.
const OWN_PG = { port: 55432, pass: "OwnerPg-p@ss:/1" };
async function startOwnPostgres() {
  const dir = join(DATA, "own-pg");
  mkdirSync(DATA, { recursive: true });
  writeFileSync(join(DATA, "own.pw"), OWN_PG.pass);
  spawnSync(bin.initdb, ["-D", dir, "-U", "postgres", "--auth-host=scram-sha-256", `--pwfile=${join(DATA, "own.pw")}`], { stdio: "ignore" });
  const child = spawn(bin.postgres, ["-D", dir, "-p", String(OWN_PG.port), "-c", "listen_addresses=127.0.0.1", "-k", dir], { stdio: "ignore" });
  for (let i = 0; i < 60; i++) {
    const c = new pg.Client({ host: "127.0.0.1", port: OWN_PG.port, user: "postgres", password: OWN_PG.pass, database: "postgres" });
    try {
      await c.connect();
      await c.query("CREATE TABLE IF NOT EXISTS inventory (id integer PRIMARY KEY, item text NOT NULL)");
      await c.query("INSERT INTO inventory VALUES (1, 'lamp'), (2, 'desk') ON CONFLICT DO NOTHING");
      await c.end();
      return child;
    } catch { await c.end().catch(() => {}); await sleep(500); }
  }
  throw new Error("the owner's own postgres did not start");
}

function findToken(value) {
  if (!value || typeof value !== "object") return null;
  for (const [k, v] of Object.entries(value)) {
    if (typeof v === "string" && /token/i.test(k) && v.split(".").length === 3) return v;
    const nested = findToken(v);
    if (nested) return nested;
  }
  return null;
}

function listeners() {
  const rows = ["tcp", "tcp6"].flatMap((f) => { try { return readFileSync(`/proc/net/${f}`, "utf8").trim().split("\n").slice(1); } catch { return []; } });
  return rows.map((l) => l.trim().split(/\s+/)).filter((c) => c[3] === "0A").map((c) => c[1]);
}

const ownPg = await startOwnPostgres();
const suite = await startSuite({ bin, dataDir: join(DATA, "native"), ports: DEFAULT_PORTS, superPass: "SmokeSuper123", migrationsDir: `${RT}/models`, appUrl: "app://osionos" });
try {
  const B = suite.bridgeUrl;
  const hdr = { "content-type": "application/json", origin: "app://osionos" };
  const email = "owner@example.org"; const password = "AsapLocal123!x";
  await fetch(`${B}/api/auth/register`, { method: "POST", headers: hdr, body: JSON.stringify({ email, password, username: "asapowner" }) });
  const login = await fetch(`${B}/api/auth/login`, { method: "POST", headers: hdr, body: JSON.stringify({ email, password }) });
  const token = findToken(await login.json().catch(() => ({})));
  verdict(Boolean(token), "owner-signed-in", `login ${login.status}`);
  const auth = { ...hdr, authorization: `Bearer ${token}` };
  const api = async (method, path, body) => {
    const r = await fetch(`${B}${path}`, { method, headers: auth, body: body && JSON.stringify(body) });
    return { status: r.status, body: await r.json().catch(() => null) };
  };
  // The owner's first workspace exists once the app has been opened; the bridge makes it on first read.
  await api("GET", "/api/workspaces");

  const ports = Object.values(suite.ports);
  const lite = validMount({ id: randomUUID(), label: "Notes file", engine: "sqlite", file: join(DATA, "notes.db") }, ports);
  const own = validMount({ id: randomUUID(), label: "Shop", engine: "postgresql", host: "127.0.0.1", port: OWN_PG.port, user: "postgres", password: OWN_PG.pass, database: "postgres" }, ports);
  await suite.setMounts([lite, own]);
  const probes = [await suite.probeMount(lite.id), await suite.probeMount(own.id)];
  verdict(probes.every((p) => p.ok), "attach-probe", JSON.stringify(probes));

  const listed = await api("GET", "/api/databases");
  const ids = (listed.body?.databases ?? []).map((d) => d.dbId).sort();
  verdict(listed.status === 200 && JSON.stringify(ids) === JSON.stringify([lite.id, own.id].sort()), "bridge-lists-attached", `${listed.status} ${JSON.stringify(listed.body).slice(0, 200)}`);
  verdict(!JSON.stringify(listed.body).includes(OWN_PG.pass) && !JSON.stringify(listed.body).includes("notes.db"), "no-dsn-to-the-app", "list carries ids, names and engines");

  const schema = await api("GET", `/api/databases/${own.id}/schema`);
  const inventory = schema.body?.tables?.find((t) => t.name === "inventory");
  verdict(schema.status === 200 && Boolean(inventory), "existing-postgres-schema", `${schema.status} tables=${(schema.body?.tables ?? []).map((t) => t.name)}`);
  const rows = await api("POST", `/api/databases/${own.id}/tables/inventory`, { op: "list", limit: 10 });
  verdict(rows.status === 200 && rows.body?.rows?.length === 2, "existing-postgres-rows", `${rows.status} ${JSON.stringify(rows.body).slice(0, 160)}`);
  const ins = await api("POST", `/api/databases/${own.id}/tables/inventory`, { op: "insert", data: { id: 3, item: "chair" } });
  const c = new pg.Client({ host: "127.0.0.1", port: OWN_PG.port, user: "postgres", password: OWN_PG.pass, database: "postgres" });
  await c.connect(); const direct = (await c.query("SELECT item FROM inventory WHERE id = 3")).rows; await c.end();
  verdict(ins.status === 200 && direct[0]?.item === "chair", "postgres-write-lands", `${ins.status} ${JSON.stringify(ins.body).slice(0, 120)}; direct=${JSON.stringify(direct)}`);

  const ddl = await api("POST", `/api/databases/${lite.id}/schema/ddl`, { op: "create_table", table: "notes", primary_key: ["id"], columns: [
    { name: "id", native_type: "INTEGER", normalized_type: "integer", nullable: false },
    { name: "title", native_type: "TEXT", normalized_type: "text", nullable: true }] });
  await api("POST", `/api/databases/${lite.id}/tables/notes`, { op: "insert", data: { id: 1, title: "first" } });
  const notes = await api("POST", `/api/databases/${lite.id}/tables/notes`, { op: "list" });
  verdict(ddl.status === 200 && notes.body?.rows?.[0]?.title === "first", "sqlite-ddl-insert-list", `ddl ${ddl.status} ${JSON.stringify(ddl.body).slice(0, 100)}; list ${notes.status} ${JSON.stringify(notes.body).slice(0, 120)}`);

  await suite.setMounts([own]);
  const after = await api("GET", "/api/databases");
  const gone = await api("POST", `/api/databases/${lite.id}/tables/notes`, { op: "list" });
  verdict((after.body?.databases ?? []).length === 1 && gone.status >= 400, "detach-cuts-access", `list ${JSON.stringify(after.body?.databases?.map((d) => d.name))}; old id ${gone.status}`);

  const bridgePid = readdirSync("/proc").filter((p) => /^\d+$/.test(p)).find((p) => {
    try { return readFileSync(`/proc/${p}/cmdline`, "utf8").includes("bridge-api.mjs"); } catch { return false; }
  });
  const bridgeEnv = bridgePid ? readFileSync(`/proc/${bridgePid}/environ`, "utf8") : "";
  verdict(Boolean(bridgePid) && !bridgeEnv.includes(OWN_PG.pass) && !bridgeEnv.includes("NANO_MOUNTS"), "dsn-only-in-router", `bridge pid ${bridgePid}: no mount password, no NANO_MOUNTS`);
  const open = listeners();
  verdict(open.length > 0 && open.every((a) => a.startsWith("0100007F:") || a.startsWith("00000000000000000000000001000000:")), "loopback-only", `${open.length} listeners`);
} finally {
  await suite.stop();
  ownPg.kill("SIGTERM");
}
writeFileSync(`${OUT}/mounts-summary.txt`, verdicts.join("\n"));
process.exit(verdicts.some((v) => v.startsWith("FAIL")) ? 1 : 0);
