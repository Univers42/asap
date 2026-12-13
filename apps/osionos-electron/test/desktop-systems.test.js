"use strict";
// The systems the owner names (Systems & data P1, DESIGN §2): kind "address" only, kept in a
// systems.json sealed exactly like mounts.json. "This computer" is built in and never stored.
const { describe, it, after } = require("node:test");
const assert = require("node:assert/strict");
const { assertOwnerOnly } = require("./owner-only");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { validSystem, loadSystems, saveSystems, createSystems } = require("../desktop-systems");

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const ID = "aaaaaaaa-0000-4000-8000-000000000001";
const AT = "2026-12-11T00:00:00.000Z";
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "systems-"));
after(() => fs.rmSync(dir, { recursive: true, force: true }));
const keychain = {
  isEncryptionAvailable: () => true,
  getSelectedStorageBackend: () => "gnome_libsecret",
  encryptString: (t) => Buffer.from(`enc(${t})`),
  decryptString: (b) => b.toString().replace(/^enc\((.*)\)$/s, "$1"),
};
const fresh = (name) => path.join(fs.mkdtempSync(path.join(dir, `${name}-`)), "systems.json");

describe("validSystem", () => {
  it("keeps a trimmed name and the host as a DSN writes it", () => {
    assert.deepEqual(validSystem({ kind: "address", label: " NAS ", host: " fd12::7 " }, ID, AT),
      { id: ID, kind: "address", label: "NAS", address: { host: "[fd12::7]" }, sources: [], createdAt: AT });
    assert.equal(validSystem({ kind: "address", label: "VPS", host: "db.example.com" }, ID, AT).address.host, "db.example.com");
  });

  it("refuses every kind but address: ssh and kube come with their own phases, local is built in", () => {
    for (const kind of ["ssh", "kube", "local", "", undefined, "__proto__"]) {
      assert.throws(() => validSystem({ kind, label: "x", host: "10.0.0.5" }, ID, AT), { status: 422, message: /address/ }, String(kind));
    }
  });

  it("holds names and hosts to the mount rules", () => {
    for (const label of ["", "   ", "a".repeat(81), "a\nb", undefined]) {
      assert.throws(() => validSystem({ kind: "address", label, host: "10.0.0.5" }, ID, AT), { status: 422, message: /Give the system a name/ }, String(label));
    }
    for (const host of ["", "  ", "db host", "http://x", "a/b", "[zz::1]", undefined]) {
      assert.throws(() => validSystem({ kind: "address", label: "x", host }, ID, AT), { status: 422, message: /Host must be/ }, String(host));
    }
  });
});

describe("loadSystems / saveSystems", () => {
  const systems = [validSystem({ kind: "address", label: "NAS", host: "10.9.8.7" }, ID, AT)];

  it("seals with the keychain: the host is not in the file, 0600, and reads back", () => {
    const file = fresh("sealed");
    assert.equal(saveSystems(file, systems, keychain), true);
    const raw = fs.readFileSync(file, "utf8");
    assert.ok(raw.startsWith("safeStorage:v1:"));
    assert.ok(!raw.includes("10.9.8.7"));
    assertOwnerOnly(file);
    assert.deepEqual(loadSystems(file, keychain), systems);
  });

  it("falls back to a 0600 plain file without a keychain or with basic_text, and says so", () => {
    for (const ss of [undefined, { ...keychain, isEncryptionAvailable: () => false }, { ...keychain, getSelectedStorageBackend: () => "basic_text" }]) {
      const file = fresh("plain");
      assert.equal(saveSystems(file, systems, ss), false);
      assertOwnerOnly(file);
      assert.deepEqual(JSON.parse(fs.readFileSync(file, "utf8")), { version: 1, systems });
      assert.deepEqual(loadSystems(file, ss), systems);
    }
    assert.deepEqual(loadSystems(path.join(dir, "none.json"), keychain), []);
  });

  it("refuses a file from a newer ASAP rather than reading it as empty and overwriting it", () => {
    const file = fresh("newer");
    fs.writeFileSync(file, JSON.stringify({ version: 2, systems }), { mode: 0o600 });
    assert.throws(() => loadSystems(file, keychain), /version 2/);
  });

  it("refuses a corrupt file with a message that does not quote it, since its text names hosts", () => {
    const file = fresh("corrupt");
    fs.writeFileSync(file, "{\"version\":1,\"systems\":[{\"address\":{\"host\":\"10.9.8.7\"}", { mode: 0o600 });
    assert.throws(() => loadSystems(file, keychain), (e) => e.status === 500 && /not valid JSON/.test(e.message) && !e.message.includes("10.9.8.7"));
    assert.equal(fs.readFileSync(file, "utf8").includes("10.9.8.7"), true);
  });
});

// Ruling systems-p1 F1/S1: a page script that can POST would otherwise probe which hosts are
// stored (409 vs 201) or store one silently. The owner sees the name and host first.
const yes = async () => true;

describe("createSystems", () => {
  it("adds an address system with a fresh id and time, whatever the body says about them", async () => {
    const store = createSystems({ file: fresh("add"), safeStorage: keychain, confirm: yes });
    const added = await store.add({ kind: "address", label: "NAS", host: "10.0.0.5", id: "local", createdAt: "x", sources: ["docker"] });
    assert.match(added.id, UUID);
    assert.ok(!Number.isNaN(Date.parse(added.createdAt)));
    assert.deepEqual(added.sources, []);
    assert.deepEqual(store.records(), [added]);
    assert.deepEqual(store.find(added.id), added);
    assert.equal(store.find("local"), null);
  });

  it("asks the owner with the name and the host before storing anything", async () => {
    const asked = [];
    const store = createSystems({ file: fresh("ask"), safeStorage: keychain, confirm: async (q) => { asked.push(q); return true; } });
    await store.add({ kind: "address", label: " NAS ", host: "fd12::7" });
    assert.deepEqual(asked, [{ label: "NAS", host: "[fd12::7]" }]);
  });

  it("answers a declined dialog the same for a stored host and a fresh one, and writes nothing", async () => {
    const file = fresh("declined");
    await createSystems({ file, safeStorage: keychain, confirm: yes }).add({ kind: "address", label: "NAS", host: "10.0.0.5" });
    const before = fs.readFileSync(file);
    for (const confirm of [async () => false, undefined]) {
      const store = createSystems({ file, safeStorage: keychain, confirm });
      const twin = await store.add({ kind: "address", label: "Other", host: "10.0.0.5" }).catch((e) => e);
      const novel = await store.add({ kind: "address", label: "New", host: "10.0.0.6" }).catch((e) => e);
      assert.deepEqual([twin.status, twin.message], [novel.status, novel.message]);
      assert.equal(twin.status, 403);
      assert.deepEqual(fs.readFileSync(file), before);
    }
  });

  it("refuses a second system for a host one already names, however it is written, once the owner said yes", async () => {
    const store = createSystems({ file: fresh("dup"), safeStorage: keychain, confirm: yes });
    await store.add({ kind: "address", label: "NAS", host: "[FD12::7]" });
    await assert.rejects(store.add({ kind: "address", label: "Other", host: "fd12::7" }), { status: 409, message: /already/ });
    assert.equal(store.records().length, 1);
  });

  it("refuses an invalid body before asking: no dialog for a request that cannot be stored", async () => {
    let asked = 0;
    const store = createSystems({ file: fresh("invalid"), safeStorage: keychain, confirm: async () => { asked += 1; return true; } });
    await assert.rejects(store.add({ kind: "address", label: "", host: "10.0.0.5" }), { status: 422 });
    assert.equal(asked, 0);
  });

  it("removes a stored system; This computer and unknown ids are refused", async () => {
    const file = fresh("remove");
    const store = createSystems({ file, safeStorage: undefined, confirm: yes });
    const kept = await store.add({ kind: "address", label: "Keep", host: "10.0.0.1" });
    const gone = await store.add({ kind: "address", label: "Gone", host: "10.0.0.2" });
    store.remove(gone.id);
    assert.deepEqual(createSystems({ file, safeStorage: undefined }).records(), [kept]);
    assert.throws(() => store.remove("local"), { status: 422, message: /This computer/ });
    assert.throws(() => store.remove(gone.id), { status: 404 });
    assert.equal(store.records().some((s) => s.id === "local"), false);
  });
});

// Ruling systems-p1 F5/S5: a stored name that reads like a built-in group would pass as one.
describe("reserved system names", () => {
  it("refuses This computer, Unsorted and Server N however they are cased or padded", () => {
    for (const label of ["This computer", " this COMPUTER ", "Unsorted", "unsorted", "Server 1", "server 12", "SERVER 3"]) {
      assert.throws(() => validSystem({ kind: "address", label, host: "10.0.0.5" }, ID, AT), { status: 422, message: /built in/ }, label);
    }
    for (const label of ["This computer 2", "Server", "Server A", "Unsorted DBs"]) {
      assert.equal(validSystem({ kind: "address", label, host: "10.0.0.5" }, ID, AT).label, label);
    }
  });

  it("checks names on adding only: a stored one still loads", () => {
    const file = fresh("reserved");
    const stored = [{ id: ID, kind: "address", label: "Unsorted", address: { host: "10.0.0.5" }, sources: [], createdAt: AT }];
    saveSystems(file, stored, keychain);
    assert.deepEqual(loadSystems(file, keychain), stored);
  });
});

// Ruling systems-p1 F2/S2: a keychain that cannot open the file must not leak its error text.
describe("an unreadable systems.json", () => {
  it("is refused with one fixed message and left as it is", () => {
    const file = fresh("unsealable");
    fs.writeFileSync(file, "safeStorage:v1:AAAA", { mode: 0o600 });
    const locked = { ...keychain, decryptString: () => { throw new Error("Error while decrypting the ciphertext provided to safeStorage.decryptString. 10.9.8.7"); } };
    assert.throws(() => loadSystems(file, locked), (e) => e.status === 503 && e.code === "KEYCHAIN_LOCKED" && !e.message.includes("10.9.8.7"));
    assert.equal(fs.readFileSync(file, "utf8"), "safeStorage:v1:AAAA");
  });

  it("leaves systems.json byte-identical on add and remove when locked (KA5)", async () => {
    const file = fresh("locked-writes");
    saveSystems(file, [validSystem({ kind: "address", label: "NAS", host: "10.9.8.7" }, ID, AT)], keychain);
    const before = fs.readFileSync(file);
    const locked = { ...keychain, decryptString: () => { throw new Error("denied"); } };
    const store = createSystems({ file, safeStorage: locked, confirm: yes });
    await assert.rejects(store.add({ kind: "address", label: "VPS", host: "10.0.0.5" }), { status: 503, code: "KEYCHAIN_LOCKED" });
    assert.throws(() => store.remove(ID), { status: 503, code: "KEYCHAIN_LOCKED" });
    assert.deepEqual(fs.readFileSync(file), before);
  });
});
