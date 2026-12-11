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
  fs.writeFileSync(binary, "#!/bin/sh\necho \"switch=${DATA_PLANE_TLS_INSECURE:-unset}\"\n", { mode: 0o700 });
  for (const [answer, expected, words] of [[true, "switch=1", "accepted unverified"], [false, "switch=unset", "certificates verified"]]) {
    const router = createRouterChild({ binary, dataDir: path.join(dir, String(answer)), readyTimeoutMs: 600, acceptsUnverifiedSqlServer: () => answer });
    await assert.rejects(router.setMounts([{ id: "m", engine: "mssql", dsn: "mssql://x" }]), /did not answer/);
    const log = fs.readFileSync(path.join(dir, String(answer), "logs", "router.log"), "utf8");
    assert.match(log, new RegExp(expected));
    assert.match(log, new RegExp(words));
    assert.doesNotMatch(log, /mssql:\/\//);
  }
  fs.rmSync(dir, { recursive: true });
});
