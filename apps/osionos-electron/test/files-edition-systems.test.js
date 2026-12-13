"use strict";
// Systems & data P1 is served beside the attached databases: where the package ships the router,
// /api/systems keeps the owner's systems in files-edition/systems.json, sealed like mounts.json;
// where no router ships, neither /api/systems nor /api/databases is served.
const { describe, it, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { startFilesEdition } = require("../desktop-files-edition");

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "files-systems-"));
after(() => fs.rmSync(dir, { recursive: true, force: true }));
const keychain = {
  isEncryptionAvailable: () => true,
  getSelectedStorageBackend: () => "gnome_libsecret",
  encryptString: (t) => Buffer.from(`enc(${t})`),
  decryptString: (b) => b.toString().replace(/^enc\((.*)\)$/s, "$1"),
};

// An existing file stands in for the router binary: the child starts only once a database is attached.
async function signedIn(routerBinary, confirmSystem) {
  const root = fs.mkdtempSync(path.join(dir, "run-"));
  const userDataDir = path.join(root, "data");
  const edition = await startFilesEdition({ nativeDir: path.join(__dirname, "..", "native"), userDataDir, documentsDir: path.join(root, "docs"), trash: async () => {}, routerBinary, safeStorage: keychain, confirmSystem });
  await edition.openDatabases();
  const send = (method, p, headers, body) => edition.localApi(new Request(`app://osionos${p}`, { method, headers: { "content-type": "application/json", ...headers }, body: body === undefined ? undefined : JSON.stringify(body) }));
  const handoff = new URL(edition.homeUrl()).hash.replace("#bridge_token=", "");
  const { session } = await (await send("POST", "/api/auth/bridge/consume", {}, { token: handoff })).json();
  const call = (method, p, body) => send(method, p, { authorization: `Bearer ${session.accessToken}` }, body);
  return { edition, call, systemsFile: path.join(userDataDir, "files-edition", "systems.json") };
}

describe("startFilesEdition serves Systems & data", () => {
  it("keeps the systems the owner adds in files-edition/systems.json, sealed", async () => {
    const binary = path.join(dir, "router");
    fs.writeFileSync(binary, "");
    const { edition, call, systemsFile } = await signedIn(binary, async () => true);
    try {
      assert.equal((await call("POST", "/api/systems", { kind: "address", label: "NAS", host: "10.9.8.7" })).status, 201);
      const raw = fs.readFileSync(systemsFile, "utf8");
      assert.ok(raw.startsWith("safeStorage:v1:"));
      assert.ok(!raw.includes("10.9.8.7"));
      const { systems } = await (await call("GET", "/api/systems")).json();
      assert.deepEqual(systems.map((s) => [s.label, s.databases]), [["This computer", 0], ["NAS", 0]]);
    } finally { await edition.stop(); }
  });

  // Ruling systems-p1 S1: main.js passes its native dialog; without one, nothing is stored.
  it("stores no system unless the owner's dialog says yes, and the default says no", async () => {
    const binary = path.join(dir, "router-declines");
    fs.writeFileSync(binary, "");
    for (const confirm of [async () => false, undefined]) {
      const { edition, call, systemsFile } = await signedIn(binary, confirm);
      try {
        assert.equal((await call("POST", "/api/systems", { kind: "address", label: "NAS", host: "10.9.8.7" })).status, 403);
        assert.equal(fs.existsSync(systemsFile), false);
      } finally { await edition.stop(); }
    }
  });

  it("serves neither /api/systems nor /api/databases where no router ships", async () => {
    const { edition, call } = await signedIn(null);
    try {
      for (const p of ["/api/systems", "/api/databases"]) assert.equal((await call("GET", p)).status, 404, p);
    } finally { await edition.stop(); }
  });
});
