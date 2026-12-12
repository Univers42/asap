"use strict";
// The router child sees only the listed parent variables (routerChild.mjs): a parent secret never
// reaches the process that dials the owner's databases.
const { it } = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const { pathToFileURL } = require("node:url");

it("childEnv keeps only the listed parent variables plus the child's own", async () => {
  const { childEnv } = await import(pathToFileURL(path.join(__dirname, "..", "native", "routerChild.mjs")).href);
  const env = childEnv({ OWN: "1" }, { PATH: "/bin", HOME: "/h", SERVICE_ROLE_KEY: "leak", OSIONOS_X: "leak", AWS_SECRET: "leak" });
  assert.deepEqual(env, { PATH: "/bin", HOME: "/h", OWN: "1" });
});

it("forgetStaleKeys removes the key store a previous launch left, and nothing else", async () => {
  const fs = require("node:fs");
  const os = require("node:os");
  const { forgetStaleKeys } = await import(pathToFileURL(path.join(__dirname, "..", "native", "routerChild.mjs")).href);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "router-keys-"));
  for (const name of ["nano_meta.db", "nano_meta.db-wal", "nano_meta.db-shm", "main.db"]) fs.writeFileSync(path.join(dir, name), "x");
  forgetStaleKeys(dir);
  forgetStaleKeys(path.join(dir, "absent"));
  assert.deepEqual(fs.readdirSync(dir), ["main.db"]);
  fs.rmSync(dir, { recursive: true });
});

// The stand-in router is a /bin/sh script, which Windows cannot start (spawn EFTYPE, CI run
// 48819304748); routerChild.mjs has no platform branch, so the other systems cover it.
const noShellScripts = process.platform === "win32" && "the stand-in router is a /bin/sh script";
it("passes the unverified-certificate switch to the router only when the caller's rule says yes, and logs which", { skip: noShellScripts }, async () => {
  const fs = require("node:fs");
  const os = require("node:os");
  const { createRouterChild } = await import(pathToFileURL(path.join(__dirname, "..", "native", "routerChild.mjs")).href);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "router-tls-"));
  const binary = path.join(dir, "fake-router.sh");
  fs.writeFileSync(binary, "#!/bin/sh\necho \"switch=${DATA_PLANE_TLS_INSECURE:-unset} journal=${DATA_PLANE_SQLITE_PRESERVE_JOURNAL:-unset} window=${DATA_PLANE_WINDOW:-unset}\"\n", { mode: 0o700 });
  for (const [answer, expected, words] of [[true, "switch=1", "accepted unverified"], [false, "switch=unset", "certificates verified"]]) {
    const router = createRouterChild({ binary, dataDir: path.join(dir, String(answer)), readyTimeoutMs: 600, acceptsUnverifiedSqlServer: () => answer });
    await assert.rejects(router.setMounts([{ id: "m", engine: "mssql", dsn: "mssql://x" }]), /did not answer/);
    const log = fs.readFileSync(path.join(dir, String(answer), "logs", "router.log"), "utf8");
    assert.match(log, new RegExp(expected));
    assert.match(log, new RegExp(words));
    assert.match(log, /journal=1/);
    assert.match(log, /window=1/);
    assert.doesNotMatch(log, /mssql:\/\//);
  }
  fs.rmSync(dir, { recursive: true });
});

it("starts the router again with the same databases when it dies, and not after a stop", { skip: noShellScripts }, async () => {
  const fs = require("node:fs");
  const os = require("node:os");
  const { createRouterChild } = await import(pathToFileURL(path.join(__dirname, "..", "native", "routerChild.mjs")).href);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "router-revive-"));
  const binary = path.join(dir, "fake-router.js");
  fs.writeFileSync(binary, `#!${process.execPath}
require("node:http").createServer((q, r) => { if (q.url === "/die") process.exit(1); r.end(process.env.NANO_MOUNTS); })
  .listen(Number(process.env.DATA_PLANE_ROUTER_PORT), "127.0.0.1");\n`, { mode: 0o700 });
  const router = createRouterChild({ binary, dataDir: path.join(dir, "data"), readyTimeoutMs: 5000 });
  const up = async () => { try { return (await fetch(`${router.url()}/v1/health`)).ok; } catch { return false; } };
  const until = async (want) => { for (let i = 0; i < 50 && (await up()) !== want; i += 1) await new Promise((r) => setTimeout(r, 100)); return up(); };
  try {
    await router.setMounts([{ id: "m", engine: "sqlite", dsn: "x" }]);
    const origin = router.url();
    await fetch(`${origin}/die`).catch(() => {});
    assert.equal(await until(true), true, "the router came back");
    assert.equal(router.url(), origin);
    assert.match(await (await fetch(`${origin}/v1/health`)).text(), /"m"/);
    await router.stop();
    assert.equal(await until(false), false);
    await new Promise((r) => setTimeout(r, 400));
    assert.equal(router.url(), null, "a stopped router stays stopped");
  } finally { await router.stop(); fs.rmSync(dir, { recursive: true }); }
});

it("turns the sorted-order cache on only when asked, with its spill directory beside the router's data", async () => {
  const fs = require("node:fs");
  const os = require("node:os");
  const { orderIndexEnv } = await import(pathToFileURL(path.join(__dirname, "..", "native", "routerChild.mjs")).href);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "router-order-"));
  assert.deepEqual(orderIndexEnv(dir, {}), {});
  assert.equal(fs.existsSync(path.join(dir, "router")), false);
  const spill = path.join(dir, "router", "tmp");
  assert.deepEqual(orderIndexEnv(dir, { ASAP_ORDER_INDEX: "1" }), { DATA_PLANE_ORDER_INDEX: "1", SQLITE_TMPDIR: spill });
  assert.equal(fs.statSync(spill).isDirectory(), true);
  fs.rmSync(dir, { recursive: true });
});
