// The packaged data-plane router on this system: started the way the files edition starts it, it
// attaches a SQLite file and reads its schema back, a round trip through grobase's engine code.
// Usage: node test/smoke/router-probe.mjs <router binary>   (exit 1 on failure; needs Node 22.5+ for node:sqlite)
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { createRouterChild } from "../../native/routerChild.mjs";

if (!process.argv[2]) { console.error("usage: router-probe.mjs <router binary>"); process.exit(2); }
// The edition always starts the router by an absolute path and refuses any other; the release
// workflow passes this one relative to the package directory.
const binary = resolve(process.argv[2]);
const dir = mkdtempSync(join(tmpdir(), "router-probe-"));
const file = join(dir, "notes.db");
const db = new DatabaseSync(file);
db.exec("CREATE TABLE notes (id INTEGER PRIMARY KEY, body TEXT); INSERT INTO notes (body) VALUES ('hello')");
db.close();

const id = "0b5e7c1a-4d2f-4a8e-9c3b-1f2e3d4c5b6a";
const router = createRouterChild({ binary, dataDir: join(dir, "data"), readyTimeoutMs: 30000 });
let rc = 1;
try {
  await router.setMounts([{ id, engine: "sqlite", dsn: file }]);
  const probe = await router.probeMount(id);
  console.log(probe.ok && probe.tables >= 1 ? "PASS" : "FAIL", "router-sqlite-schema —", JSON.stringify(probe));
  if (probe.ok && probe.tables >= 1) rc = 0;
} catch (e) {
  console.log("FAIL router-starts —", e.message);
} finally {
  await router.stop();
  rmSync(dir, { recursive: true, force: true });
}
process.exit(rc);
