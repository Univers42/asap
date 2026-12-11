"use strict";
// A mounts.json written before Systems & data (DESIGN §2 MountRecord: "today's record + optional
// fields; nothing rewritten") loads, lists and saves byte for byte as it did. The fixture is what
// JSON.stringify wrote, including a mount stored before 0.6.2 with no host.
const { describe, it, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const { validMount, loadMounts, saveMounts } = require("../desktop-mounts");
const { createDatabases } = require("../desktop-databases");

const FIXTURE = path.join(__dirname, "fixtures", "mounts-before-systems.json");
const BYTES = fs.readFileSync(FIXTURE, "utf8");
const SEALED = "safeStorage:v1:";
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "old-mounts-"));
after(() => fs.rmSync(dir, { recursive: true, force: true }));
const keychain = {
  isEncryptionAvailable: () => true,
  getSelectedStorageBackend: () => "gnome_libsecret",
  encryptString: (t) => Buffer.from(`enc(${t})`),
  decryptString: (b) => b.toString().replace(/^enc\((.*)\)$/s, "$1"),
};
const LISTED = [
  { id: "0b6f1c2a-4c1e-4f7e-9a3b-111111111111", label: "Shop", engine: "postgresql" },
  { id: "0b6f1c2a-4c1e-4f7e-9a3b-222222222222", label: "Blog (attached before 0.6.2)", engine: "mysql" },
  { id: "0b6f1c2a-4c1e-4f7e-9a3b-333333333333", label: "Notes", engine: "sqlite" },
  { id: "0b6f1c2a-4c1e-4f7e-9a3b-444444444444", label: "Ledger", engine: "mssql" },
];
let n = 0;
function copy() {
  const file = path.join(dir, `mounts-${++n}.json`);
  fs.copyFileSync(FIXTURE, file);
  return file;
}
const unsealed = (file) => keychain.decryptString(Buffer.from(fs.readFileSync(file, "utf8").slice(SEALED.length), "base64"));
const ID = "0b6f1c2a-4c1e-4f7e-9a3b-555555555555";

describe("an old mounts.json", () => {
  it("lists the same id, name and engine, in the same order", () => {
    const databases = createDatabases({ file: copy(), safeStorage: null, router: () => null });
    assert.deepEqual(databases.list(), LISTED);
  });

  it("answers GET /api/databases exactly as before when systems are not wired", async () => {
    const { createLocalApi } = await import(pathToFileURL(path.join(__dirname, "..", "native", "localApi.mjs")).href);
    const databases = createDatabases({ file: copy(), safeStorage: null, router: () => null });
    const api = createLocalApi({ session: { verify: (h) => h === "Bearer t" }, registry: { stores: () => [] }, databases, serve: async () => new Response("{}") });
    const res = await api(new Request("app://osionos/api/databases", { headers: { authorization: "Bearer t" } }));
    assert.deepEqual(await res.json(), { databases: LISTED.map(({ id, label, engine }) => ({ id, name: label, engine })) });
  });

  it("saves back byte for byte, plain and sealed", () => {
    const plain = copy();
    assert.equal(saveMounts(plain, loadMounts(plain, null), null), false);
    assert.equal(fs.readFileSync(plain, "utf8"), BYTES);
    const sealed = copy();
    assert.equal(saveMounts(sealed, loadMounts(sealed, keychain), keychain), true);
    assert.equal(unsealed(sealed), BYTES);
    assert.equal(saveMounts(sealed, loadMounts(sealed, keychain), keychain), true);
    assert.equal(unsealed(sealed), BYTES);
  });

  it("keeps a record's systemId, app and via through a load and a save", () => {
    const file = copy();
    const added = { ...JSON.parse(BYTES)[0], id: ID, systemId: "local", app: { kind: "manual", name: "Shop" }, via: { kind: "ssh", systemId: "x", targetHost: "127.0.0.1", targetPort: 5432 } };
    saveMounts(file, [...loadMounts(file, null), added], null);
    const text = fs.readFileSync(file, "utf8");
    saveMounts(file, loadMounts(file, null), null);
    assert.equal(fs.readFileSync(file, "utf8"), text);
    assert.deepEqual(loadMounts(file, null).at(-1), added);
  });
});

describe("validMount and the Systems & data fields", () => {
  const SUITE = [54329];
  const base = { id: ID, label: "Shop", engine: "postgresql", host: "10.0.0.5", user: "app", password: "pw", database: "shop" };

  it("writes an old-shaped record exactly as before", () => {
    assert.equal(JSON.stringify(validMount(base, SUITE)),
      `{"id":"${ID}","engine":"postgresql","label":"Shop","dsn":"postgres://app:pw@10.0.0.5:5432/shop","host":"10.0.0.5"}`);
    assert.equal(JSON.stringify(validMount({ id: ID, label: "Notes", engine: "sqlite", file: "/n.db" }, SUITE)),
      `{"id":"${ID}","engine":"sqlite","label":"Notes","dsn":"/n.db"}`);
  });

  it("keeps the owner's system pick: This computer or a stored system's id", () => {
    assert.equal(validMount({ ...base, systemId: "local" }, SUITE).systemId, "local");
    assert.equal(validMount({ ...base, systemId: "aaaaaaaa-0000-4000-8000-000000000001" }, SUITE).systemId, "aaaaaaaa-0000-4000-8000-000000000001");
    for (const systemId of ["", "LOCAL", "derived:x", "__proto__", 7, null]) {
      assert.throws(() => validMount({ ...base, systemId }, SUITE), { status: 422, message: /system/ }, String(systemId));
    }
  });

  // Ruling systems-p1 F4/S4: ["<uuid>"] printed as a valid id and was stored as an array.
  it("refuses a system pick that is not a string, even one that prints as a valid id", () => {
    const uuid = "aaaaaaaa-0000-4000-8000-000000000001";
    for (const systemId of [[uuid], ["local"], { toString: () => uuid }, 1]) {
      assert.throws(() => validMount({ ...base, systemId }, SUITE), { status: 422, message: /system/ }, JSON.stringify(systemId));
    }
  });

  it("keeps a manual or native app with a trimmed name, and refuses the kinds P1 cannot produce", () => {
    assert.deepEqual(validMount({ ...base, app: { kind: "manual", name: " Shop ", extra: 1 } }, SUITE).app, { kind: "manual", name: "Shop" });
    assert.deepEqual(validMount({ ...base, app: { kind: "native", name: "postgres" } }, SUITE).app, { kind: "native", name: "postgres" });
    for (const app of [{ kind: "compose", name: "x" }, { kind: "manual", name: "" }, { kind: "manual", name: "a".repeat(81) }, "Shop", null]) {
      assert.throws(() => validMount({ ...base, app }, SUITE), { status: 422 }, JSON.stringify(app));
    }
  });

  it("drops via: P1 builds no tunnel, so the router must never dial a far-side address from here", () => {
    const m = validMount({ ...base, via: { kind: "ssh", systemId: "x", targetHost: "127.0.0.1", targetPort: 5432 } }, SUITE);
    assert.equal(Object.hasOwn(m, "via"), false);
  });
});
