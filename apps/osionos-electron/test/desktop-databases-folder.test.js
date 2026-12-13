"use strict";
// "Attach a folder" (ruling attach-folder AF1–AF8, AF11–AF14): the owner picks a folder and says
// yes once; only real SQLite files directly in it are attached, and one bad file costs nothing else.
const { describe, it, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const { createDatabases, MOUNTS_MAX } = require("../desktop-databases");
const { isLocalFile } = require("../desktop-sqlite-folder");

const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "attach-folder-")));
after(() => fs.rmSync(root, { recursive: true, force: true }));
let n = 0;
const SQLITE = Buffer.concat([Buffer.from("SQLite format 3\0", "latin1"), Buffer.alloc(84)]);

// A folder holding one file per name; a name ending in ".txt" or "empty" is not a SQLite file.
function folder(names) {
  const dir = path.join(root, `pick-${++n}`);
  fs.mkdirSync(dir);
  for (const name of names) fs.writeFileSync(path.join(dir, name), name === "empty.db" ? "" : name.endsWith(".txt") ? "hello" : SQLITE);
  return dir;
}

// A router that opens every file except those named "broken…", and records each restart.
function fakeRouter() {
  const restarts = [];
  let mounts = [];
  let probing = 0;
  const router = {
    restarts, mostProbesAtOnce: 0,
    async setMounts(next) { await new Promise((r) => setTimeout(r, 5)); mounts = next; restarts.push(next.map((m) => m.label)); },
    async probeMount(id) {
      router.mostProbesAtOnce = Math.max(router.mostProbesAtOnce, ++probing);
      await new Promise((r) => setTimeout(r, 2));
      probing--;
      const mount = mounts.find((m) => m.id === id);
      if (mount?.label.startsWith("hangs")) throw new Error("The operation was aborted due to timeout");
      return mount && !mount.label.startsWith("broken") ? { ok: true, tables: 1 } : { ok: false, message: "file is not a database" };
    },
  };
  return router;
}

function store({ dir, confirmFolder = async () => true, router = fakeRouter(), chooseFolder = async () => dir } = {}) {
  const file = path.join(root, `mounts-${++n}.json`);
  const asked = [];
  const databases = createDatabases({ file, safeStorage: null, router: () => router, confirm: async () => true, chooseFolder, confirmFolder: async (q) => { asked.push(q); return confirmFolder(q); } });
  return { databases, router, file, asked };
}

const names = (list) => list.map((m) => m.label ?? m.name).sort();

describe("attachFolder", () => {
  it("attaches every SQLite file of the folder with one router restart, named by its file", async () => {
    const dir = folder(["a.db", "b.sqlite3", "notes.txt", "empty.db"]);
    fs.mkdirSync(path.join(dir, "sub"));
    fs.writeFileSync(path.join(dir, "sub", "deep.db"), SQLITE);
    fs.symlinkSync(path.join(dir, "a.db"), path.join(dir, "link.db"));
    const { databases, router, asked } = store({ dir });
    const answer = await databases.attachFolder();
    assert.deepEqual(names(answer.attached), ["a.db", "b.sqlite3"]);
    assert.deepEqual(answer.skipped, []);
    assert.deepEqual(asked, [{ folder: dir, names: ["a.db", "b.sqlite3"] }]);
    assert.equal(router.restarts.length, 1);
    assert.deepEqual(databases.records().map((m) => m.dsn).sort(), [path.join(dir, "a.db"), path.join(dir, "b.sqlite3")]);
    assert.doesNotMatch(JSON.stringify(answer), new RegExp(root.replaceAll("\\", "\\\\")), "the answer carries a path");
  });

  it("drops only the files the router cannot open, in two restarts", async () => {
    const dir = folder(["good.db", "broken.db", "hangs.db"]);
    const { databases, router } = store({ dir });
    const answer = await databases.attachFolder();
    assert.deepEqual(names(answer.attached), ["good.db"]);
    assert.deepEqual(answer.skipped, [{ name: "broken.db", reason: "could_not_open" }, { name: "hangs.db", reason: "could_not_open" }]);
    assert.equal(router.restarts.length, 2);
    assert.deepEqual(router.restarts.at(-1), ["good.db"]);
    assert.deepEqual(names(databases.list()), ["good.db"]);
  });

  it("skips a file that is already attached", async () => {
    const dir = folder(["a.db", "b.db"]);
    const { databases } = store({ dir });
    await databases.attach({ id: "5b2f3c1e-0000-4000-8000-000000000001", label: "Mine", engine: "sqlite", file: path.join(dir, "a.db") });
    const answer = await databases.attachFolder();
    assert.deepEqual(names(answer.attached), ["b.db"]);
    assert.deepEqual(answer.skipped, [{ name: "a.db", reason: "already_attached" }]);
    assert.deepEqual(names(databases.list()), ["Mine", "b.db"]);
  });

  it("skips a file whose name cannot be shown safely", async () => {
    const dir = folder(["ok.db", "evil‮gnp.db"]);
    const answer = await store({ dir }).databases.attachFolder();
    assert.deepEqual(names(answer.attached), ["ok.db"]);
    assert.deepEqual(answer.skipped.map((s) => s.reason), ["bad_name"]);
  });

  it("refuses more than MOUNTS_MAX databases in total before asking, and writes nothing", async () => {
    const dir = folder(Array.from({ length: MOUNTS_MAX + 1 }, (_, i) => `t${i}.db`));
    const { databases, router, asked, file } = store({ dir });
    await assert.rejects(databases.attachFolder(), (e) => e.status === 422 && e.message.includes(`${MOUNTS_MAX + 1} new SQLite files`));
    assert.deepEqual([asked, router.restarts, fs.existsSync(file)], [[], [], false]);
  });

  it("does nothing when the owner declines the dialog or picks no folder", async () => {
    const declined = store({ dir: folder(["a.db"]), confirmFolder: async () => false });
    await assert.rejects(declined.databases.attachFolder(), (e) => e.status === 403);
    const unpicked = store({ chooseFolder: async () => null });
    await assert.rejects(unpicked.databases.attachFolder(), (e) => e.status === 403);
    assert.deepEqual([declined.router.restarts, unpicked.router.restarts, fs.existsSync(declined.file)], [[], [], false]);
  });

  it("answers 409 to a second pick while the first dialog is open", async () => {
    let release;
    const { databases } = store({ chooseFolder: () => new Promise((resolve) => { release = resolve; }) });
    const first = databases.attachFolder();
    await assert.rejects(databases.attachFolder(), (e) => e.status === 409);
    release(null);
    await assert.rejects(first, (e) => e.status === 403);
  });

  it("puts the router back on the databases it had when it will not start with the new files", async () => {
    const dir = folder(["a.db", "b.db"]);
    const { databases, router, file } = store({ dir });
    await databases.attach({ id: "5b2f3c1e-0000-4000-8000-000000000002", label: "Mine", engine: "sqlite", file: path.join(dir, "a.db") });
    const saved = fs.readFileSync(file, "utf8");
    const set = router.setMounts;
    router.setMounts = async (next) => { if (next.length > 1) throw new Error("too many open files"); return set(next); };
    await assert.rejects(databases.attachFolder(), (e) => e.status === 503 && /too many open files/.test(e.message));
    assert.deepEqual(router.restarts.at(-1), ["Mine"]);
    assert.equal(fs.readFileSync(file, "utf8"), saved);
  });

  it("runs in the queue of single attaches, so neither is lost", async () => {
    const dir = folder(["a.db", "b.db"]);
    const { databases, router } = store({ dir });
    const batch = databases.attachFolder();
    const single = databases.attachDsn({ engine: "postgresql", name: "Shop", dsn: "postgresql://app:pw@127.0.0.1:5432/shop" });
    await Promise.all([batch, single]);
    assert.deepEqual(names(databases.list()), ["Shop", "a.db", "b.db"]);
    assert.equal(router.restarts.at(-1).length, 3);
  });

  it("probes at most four files at once", async () => {
    const dir = folder(Array.from({ length: 12 }, (_, i) => `t${i}.db`));
    const { databases, router } = store({ dir });
    assert.equal((await databases.attachFolder()).attached.length, 12);
    assert.equal(router.mostProbesAtOnce, 4);
  });

  it("skips zero-block files only at or above 4096 bytes on Windows and above 0 bytes elsewhere", () => {
    const cases = [
      ["win32", true, 100, 0, true],
      ["win32", true, 4095, 0, true],
      ["win32", true, 4096, 0, false],
      ["win32", true, 8192, 16, true],
      ["win32", true, 0, 0, true],
      ["win32", false, 100, 0, false],
      ["linux", true, 100, 0, false],
      ["linux", true, 100, 8, true],
      ["darwin", true, 8192, 0, false],
    ];
    for (const [platform, isFile, size, blocks, expected] of cases) {
      assert.equal(isLocalFile({ isFile: () => isFile, size, blocks }, platform), expected, `${platform} isFile=${isFile} size=${size} blocks=${blocks}`);
    }
  });
});

describe("POST /api/databases/folder", () => {
  it("needs the session, reads no path from the body, and answers names only", async () => {
    const { createLocalApi } = await import(pathToFileURL(path.join(__dirname, "..", "native", "localApi.mjs")).href);
    const dir = folder(["a.db"]);
    const elsewhere = folder(["secret.db"]);
    const { databases } = store({ dir });
    const api = createLocalApi({ session: { verify: (h) => h === "Bearer t" }, registry: { stores: () => [] }, databases, serve: async () => null });
    const post = (headers, body) => api(new Request("app://osionos/api/databases/folder", { method: "POST", headers, body }));
    assert.equal((await post({ "content-type": "application/json" }, "{}")).status, 401);
    const res = await post({ authorization: "Bearer t", "content-type": "application/json" }, JSON.stringify({ path: elsewhere, folder: elsewhere, dir: elsewhere }));
    assert.equal(res.status, 200);
    assert.deepEqual(Object.keys((await res.json()).attached[0]).sort(), ["engine", "id", "name"]);
    assert.deepEqual(names(databases.list()), ["a.db"]);
  });
});
