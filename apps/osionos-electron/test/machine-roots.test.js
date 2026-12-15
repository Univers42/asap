"use strict";
// The folders of a machine shown in the Explorer (ruling machines-ssh MS18, MS23): one sealed file
// written whole, records that carry only a label to the page, and ids no local root ever holds.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { sealedFiles } = require("../desktop-seal.js");
const { defer } = require("./support/defer.js");

const A = "0b6c2f1e-4a7d-4c3b-9f21-6d8e5a4b3c2d";
const B = "7a1d3c5e-2b4f-4a6c-8d0e-1f3a5b7c9d2e";

async function open(t, extra = {}) {
  const { openMachineRoots } = await import("../native/machineRoots.mjs");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "machine-roots-"));
  defer(t, () => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, "files-edition", "machine-folders.json");
  const store = openMachineRoots({ file, files: sealedFiles(null), ...extra });
  return { store, file, dir };
}

test("a machine folder is stored editable (no readOnly field) and listed by its machine with a label only (MS18, MS23)", async (t) => {
  const { store, file } = await open(t);
  const added = await store.add({ machine: A, path: "/home/zz-probe-user/code", label: "~/code" });
  assert.match(added.id, /^[a-f0-9]{16}$/);
  assert.deepEqual(added, { id: added.id, label: "~/code" });
  assert.deepEqual(store.list(A), [{ id: added.id, label: "~/code" }]);
  assert.deepEqual(store.list(B), []);
  assert.deepEqual(store.find(added.id), { id: added.id, machine: A, path: "/home/zz-probe-user/code", label: "~/code" });
  assert.equal(store.has(added.id), true);
  // Windows has no POSIX mode bits: node reports every writable file as 0o666 there.
  assert.equal(fs.statSync(file).mode & 0o777, process.platform === "win32" ? 0o666 : 0o600);
  assert.deepEqual(fs.readdirSync(path.dirname(file)), ["machine-folders.json"], "temp then rename leaves no temp file");
  assert.equal(JSON.parse(fs.readFileSync(file, "utf8")).version, 1);
});

test("adding the same folder again answers the same root", async (t) => {
  const { store } = await open(t);
  const first = await store.add({ machine: A, path: "/srv/x", label: "x" });
  assert.deepEqual(await store.add({ machine: A, path: "/srv/x", label: "x" }), first);
  assert.notEqual((await store.add({ machine: B, path: "/srv/x", label: "x" })).id, first.id);
});

test("an absolute, empty, or control/format-character label is never stored (MS23, MS48)", async (t) => {
  const { store } = await open(t);
  for (const label of ["/home/zz-probe-user/code", "", 7, "txt.\u202Egpj", "~/two\nlines", "a\u2028b"]) {
    await assert.rejects(store.add({ machine: A, path: "/srv/x", label }), (error) => error.wireCode === "Io");
  }
});

test("a label past 80 characters is never stored, one of 80 is (MS57, validLabel parity)", async (t) => {
  const { store } = await open(t);
  for (const label of [`~/${"a".repeat(79)}`, "b".repeat(4096)]) {
    await assert.rejects(store.add({ machine: A, path: "/srv/x", label }), (error) => error.wireCode === "Io", label.length);
  }
  assert.equal((await store.add({ machine: A, path: "/srv/x", label: `~/${"a".repeat(78)}` })).label.length, 80);
});

test("a new id skips one a local root or this store already holds", async (t) => {
  const ids = ["aaaaaaaaaaaaaaaa", "bbbbbbbbbbbbbbbb", "aaaaaaaaaaaaaaaa", "cccccccccccccccc"];
  const { store } = await open(t, { newId: () => ids.shift(), isTaken: async (id) => id === "bbbbbbbbbbbbbbbb" });
  assert.equal((await store.add({ machine: A, path: "/srv/1", label: "1" })).id, "aaaaaaaaaaaaaaaa");
  assert.equal((await store.add({ machine: A, path: "/srv/2", label: "2" })).id, "cccccccccccccccc");
});

test("a machine holds at most 32 folders; the 33rd answers NoSpace", async (t) => {
  const { store } = await open(t);
  for (let index = 0; index < 32; index += 1) await store.add({ machine: A, path: `/srv/${index}`, label: `${index}` });
  await assert.rejects(store.add({ machine: A, path: "/srv/33", label: "33" }), (error) => error.wireCode === "NoSpace");
  await store.add({ machine: B, path: "/srv/33", label: "33" });
});

test("remove drops one folder and removeAllOf every folder of one machine", async (t) => {
  const { store } = await open(t);
  const one = await store.add({ machine: A, path: "/srv/1", label: "1" });
  await store.add({ machine: A, path: "/srv/2", label: "2" });
  const other = await store.add({ machine: B, path: "/srv/3", label: "3" });
  store.remove(one.id);
  assert.equal(store.has(one.id), false);
  assert.equal(store.removeAllOf(A).length, 1);
  assert.deepEqual(store.list(A), []);
  assert.deepEqual(store.list(B), [{ id: other.id, label: "3" }]);
});

test("a damaged file reads as no folders and is never rewritten", async (t) => {
  const { store, file } = await open(t);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, "{nope", { mode: 0o600 });
  assert.deepEqual(store.list(A), []);
  assert.equal(store.find("aaaaaaaaaaaaaaaa"), null);
  await assert.rejects(store.add({ machine: A, path: "/srv/x", label: "x" }), (error) => error.wireCode === "Io");
  assert.equal(store.removeAllOf(A).length, 0);
  assert.equal(fs.readFileSync(file, "utf8"), "{nope");
});

test("a local root's new id skips one a machine folder holds, and the local ids are listed for the machine store", async (t) => {
  const { openHostRoots } = await import("../native/hostRoots.mjs");
  const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "machine-roots-local-")));
  defer(t, () => fs.rmSync(base, { recursive: true, force: true }));
  const home = path.join(base, "home");
  fs.mkdirSync(path.join(home, "code"), { recursive: true });
  const ids = ["aaaaaaaaaaaaaaaa", "dddddddddddddddd"];
  const roots = openHostRoots({ userData: path.join(home, ".config", "ASAP"), home, newId: () => ids.shift(), isTaken: (id) => id === "aaaaaaaaaaaaaaaa" });
  const added = await roots.add(path.join(home, "code"));
  assert.equal(added.id, "dddddddddddddddd");
  assert.deepEqual(await roots.ids(), ["dddddddddddddddd"]);
});

// A sealed-files double that counts reads and can refuse the next one, as a keychain that says no.
function counted(files) {
  const spy = { reads: 0, refuseNext: false };
  spy.files = {
    ...files,
    read: (file) => {
      spy.reads += 1;
      if (spy.refuseNext) { spy.refuseNext = false; throw new Error("keychain said no"); }
      return files.read(file);
    },
  };
  return spy;
}

test("the folder list is read and unsealed once for N ops, and this store's writes keep it current (P1)", async (t) => {
  const spy = counted(sealedFiles(null));
  const { store } = await open(t, { files: spy.files });
  const one = await store.add({ machine: A, path: "/srv/1", label: "1" });
  const two = await store.add({ machine: A, path: "/srv/2", label: "2" });
  for (let index = 0; index < 50; index += 1) {
    assert.equal(store.has(one.id), true);
    assert.equal(store.find(two.id).path, "/srv/2");
    assert.equal(store.list(A).length, 2);
  }
  store.remove(one.id);
  assert.deepEqual(store.list(A), [two]);
  assert.equal(store.removeAllOf(A).length, 1);
  assert.deepEqual(store.list(A), []);
  assert.equal(spy.reads, 1);
});

test("a refused read is not kept: the next op reads the file again (P1)", async (t) => {
  const { store: writer, file } = await open(t);
  const added = await writer.add({ machine: A, path: "/srv/1", label: "1" });
  const { openMachineRoots } = await import("../native/machineRoots.mjs");
  const spy = counted(sealedFiles(null));
  const reader = openMachineRoots({ file, files: spy.files });
  spy.refuseNext = true;
  assert.deepEqual(reader.list(A), []);
  assert.deepEqual(reader.list(A), [added]);
  reader.find(added.id).path = "/elsewhere";
  assert.equal(reader.find(added.id).path, "/srv/1", "a caller cannot change the kept copy");
  assert.equal(spy.reads, 2);
});

test("MW18, MW35: the owner's read-only choice is stored in the sealed file, survives a reopen and can be taken back; the list still shows a label only", async (t) => {
  const { store, file } = await open(t);
  const added = await store.add({ machine: A, path: "/srv/w", label: "w" });
  assert.equal(await store.setAllowEdits(added.id, false), true);
  assert.equal(store.find(added.id).readOnly, true);
  assert.deepEqual(store.list(A), [{ id: added.id, label: "w" }]);
  const { openMachineRoots } = await import("../native/machineRoots.mjs");
  assert.equal(openMachineRoots({ file, files: sealedFiles(null) }).find(added.id).readOnly, true);
  assert.equal(await store.setAllowEdits(added.id, true), true);
  assert.deepEqual(store.find(added.id), { id: added.id, machine: A, path: "/srv/w", label: "w" });
  assert.equal(await store.setAllowEdits("ffffffffffffffff", true), false);
});

test("MW37: a folder the server refuses is added read-only with its reason, and allowing edits drops both", async (t) => {
  const { store } = await open(t);
  const added = await store.add({ machine: A, path: "/srv/r", label: "r", readOnly: true, why: "server-read-only" });
  assert.deepEqual(store.find(added.id), { id: added.id, machine: A, path: "/srv/r", label: "r", readOnly: true, why: "server-read-only" });
  await store.setAllowEdits(added.id, true);
  assert.deepEqual(store.find(added.id), { id: added.id, machine: A, path: "/srv/r", label: "r" });
});

test("MW35: the legacy allowEdits field is ignored on read and never written again; only readOnly:true holds", async (t) => {
  const { store, file } = await open(t);
  const files = sealedFiles(null);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const legacy = [
    { id: "a".repeat(16), machine: A, path: "/srv/1", label: "1", allowEdits: false },
    { id: "b".repeat(16), machine: A, path: "/srv/2", label: "2", readOnly: "yes" },
    { id: "c".repeat(16), machine: A, path: "/srv/3", label: "3", readOnly: true, allowEdits: true },
  ];
  files.write(file, JSON.stringify({ version: 1, roots: legacy }));
  assert.equal(store.find("a".repeat(16)).readOnly, undefined);
  assert.equal(store.find("b".repeat(16)).readOnly, undefined);
  assert.equal(store.find("c".repeat(16)).readOnly, true);
  await store.add({ machine: A, path: "/srv/4", label: "4" });
  assert.doesNotMatch(files.read(file).text, /allowEdits/);
});
