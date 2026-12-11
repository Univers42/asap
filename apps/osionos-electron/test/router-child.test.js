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
