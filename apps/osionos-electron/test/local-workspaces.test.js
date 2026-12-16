"use strict";
// groot ADR 0100: the registry attaches a "This computer" folder as a workspace (LF40-LF42) and
// detaches it without touching a file (LF46). A folder that moved or vanished is listed missing
// and no store is opened on it (LF18).
// Needs the bundled codec: CODEC_DEPS=<dir> node native/build-codec.mjs
const { describe, it, before, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const { treeHash } = require("./tree-hash");

const NATIVE = path.join(__dirname, "..", "native");
let codec, openRegistry;

before(async () => {
  codec = await import(pathToFileURL(path.join(NATIVE, ".generated", "omdCodec.mjs")).href);
  ({ openRegistry } = await import(pathToFileURL(path.join(NATIVE, "localWorkspaces.mjs")).href));
});

// Some of these folders hold tens of thousands of files (the LF41 caps); left behind, a few runs
// use up /tmp's inodes.
const made = [];
const tempDir = (prefix) => { const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix)); made.push(dir); return dir; };
after(() => { for (const dir of made) fs.rmSync(dir, { recursive: true, force: true }); });

function rig() {
  const home = fs.realpathSync.native(tempDir("asap-registry-"));
  const configPath = path.join(home, "userData", "workspaces.json");
  const trashed = [];
  const open = () => openRegistry({ configPath, base: path.join(home, "Documents", "ASAP"), ownerId: "u1", codec, trash: async (p) => { trashed.push(p); } });
  const folder = (name, files = {}) => {
    const dir = path.join(home, name);
    for (const [rel, text] of Object.entries(files)) { fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true }); fs.writeFileSync(path.join(dir, rel), text); }
    fs.mkdirSync(dir, { recursive: true });
    return dir;
  };
  return { home, configPath, open, folder, trashed, config: () => fs.readFileSync(configPath, "utf8") };
}

const ROOT_ID = "0123456789abcdef";
const external = (registry) => registry.list().filter((w) => w.settings.external);

describe("attaching a folder as a workspace (ADR 0100 LF40-LF42)", () => {
  it("LF40 writes the record {dir: realpath, external: true, rootId} and lists it as external", async () => {
    const { open, folder, configPath } = rig();
    const dir = folder("repo", { "a.omd": "# A\n" });
    const registry = open();
    const w = await registry.attach({ dir, name: "repo", rootId: ROOT_ID });
    const record = JSON.parse(fs.readFileSync(configPath, "utf8")).workspaces.find((x) => x.id === w.id);
    assert.deepEqual(Object.keys(record).sort(), ["createdAt", "dir", "external", "id", "name", "rootId", "slug"]);
    assert.equal(record.dir, fs.realpathSync.native(dir));
    assert.equal(record.external, true);
    assert.equal(record.rootId, ROOT_ID);
    assert.deepEqual(external(registry).map((x) => [x.id, x.settings.rootId, x.settings.missing]), [[w.id, ROOT_ID, false]]);
    assert.equal(registry.list().find((x) => !x.settings.external).settings.external, undefined, "an own workspace's row is unchanged");
  });

  it("LF42 attach, a full listing and a reopened registry change no file and no mtime", async () => {
    const { open, folder } = rig();
    const files = {};
    for (let i = 0; i < 500; i += 1) files[`n/n${i}.omd`] = `# Note ${i}\n\nbody\n`;
    const dir = folder("repo", files);
    const before = treeHash(dir, { mtimes: true });
    const registry = open();
    const w = await registry.attach({ dir, name: "repo", rootId: ROOT_ID });
    assert.equal(registry.store(w.id).list().length, 500);
    assert.equal(open().store(w.id).list().length, 500);
    assert.equal(treeHash(dir, { mtimes: true }), before);
    assert.equal(fs.existsSync(path.join(dir, ".asap-lock")), false);
  });

  it("LF41 refuses a 60 000-entry folder with the counts and leaves workspaces.json byte-identical", async () => {
    const { open, folder, config } = rig();
    const dir = folder("big");
    for (let d = 0; d < 60; d += 1) {
      fs.mkdirSync(path.join(dir, `d${d}`));
      for (let f = 0; f < 1000; f += 1) fs.writeFileSync(path.join(dir, `d${d}`, `f${f}.o`), "");
    }
    const registry = open();
    const before = config();
    await assert.rejects(registry.attach({ dir, name: "big", rootId: ROOT_ID }), (e) => {
      assert.equal(e.code, "ETOOLARGE");
      assert.ok(e.counts.entries > 50_000, `counted ${e.counts.entries}`);
      assert.match(e.message, /50000 entries/);
      return true;
    });
    assert.equal(config(), before);
    assert.equal(external(registry).length, 0);
  });

  it("LF39 refuses a folder already attached (through a link too), a nested one and an own workspace", async () => {
    const { home, open, folder, config } = rig();
    const dir = folder("repo", { "sub/a.omd": "# A\n" });
    fs.symlinkSync(dir, path.join(home, "repo-link"));
    const registry = open();
    await registry.attach({ dir, name: "repo", rootId: ROOT_ID });
    const before = config();
    for (const other of [path.join(home, "repo-link"), path.join(dir, "sub"), home, registry.list()[0].settings.localFolder]) {
      await assert.rejects(registry.attach({ dir: other, name: "x", rootId: "fedcba9876543210" }), (e) => e.code === "EOVERLAP", other);
    }
    assert.equal(config(), before);
  });
});

describe("detaching a folder workspace (ADR 0100 LF46)", () => {
  it("LF46 drops the record and the store, never trashes, and the tree hash is unchanged", async () => {
    const { open, folder, trashed, configPath } = rig();
    const dir = folder("repo", { "a.omd": "# A\n", "docs.omd": "# Docs\n", "docs/x.sh": "echo\n" });
    const registry = open();
    const w = await registry.attach({ dir, name: "repo", rootId: ROOT_ID });
    registry.store(w.id).list();
    const before = treeHash(dir, { mtimes: true });
    assert.equal(registry.detach(w.id), true);
    assert.equal(registry.store(w.id), null);
    assert.equal(external(registry).length, 0);
    assert.equal(JSON.parse(fs.readFileSync(configPath, "utf8")).workspaces.some((x) => x.id === w.id), false);
    assert.equal(treeHash(dir, { mtimes: true }), before);
    assert.deepEqual(trashed, []);
  });

  it("LF46 closes the watcher before it returns: a later edit is never reported", async () => {
    const { open, folder } = rig();
    const dir = folder("repo", { "a.omd": "# A\n" });
    const registry = open();
    const seen = [];
    const stop = registry.watch((change) => { if (!change.membership) seen.push(change.workspaceId); });
    const w = await registry.attach({ dir, name: "repo", rootId: ROOT_ID });
    registry.detach(w.id);
    fs.writeFileSync(path.join(dir, "b.omd"), "# B\n");
    await new Promise((resolve) => setTimeout(resolve, 500));
    stop();
    assert.deepEqual(seen.filter((id) => id === w.id), []);
  });

  it("LF40/LF46 tells the watch listener a folder joined and left the workspace list, with no page ids", async () => {
    const { open, folder } = rig();
    const registry = open();
    const seen = [];
    const stop = registry.watch((change) => { if (change.membership) seen.push(change); });
    const w = await registry.attach({ dir: folder("repo", { "a.omd": "# A\n" }), name: "repo", rootId: ROOT_ID });
    const v = await registry.attach({ dir: folder("notes", { "n.omd": "# N\n" }), name: "notes", rootId: "c".repeat(16) });
    registry.detach(w.id);
    assert.deepEqual(registry.detachRoot("c".repeat(16)), [v.id]);
    assert.equal(registry.detach(registry.list()[0].id), false);
    stop();
    const shape = (workspaceId, membership) => ({ workspaceId, changed: [], removed: [], membership });
    assert.deepEqual(seen, [shape(w.id, "attached"), shape(v.id, "attached"), shape(w.id, "detached"), shape(v.id, "detached")]);
  });

  it("LF46 never detaches the app's own workspace", () => {
    const { open } = rig();
    const registry = open();
    const own = registry.list()[0];
    assert.equal(registry.detach(own.id), false);
    assert.equal(registry.list().length, 1);
  });

  it("LF46 detachRoot detaches the workspace attached from that root, and forRoot names it", async () => {
    const { open, folder } = rig();
    const registry = open();
    const w = await registry.attach({ dir: folder("repo"), name: "repo", rootId: ROOT_ID });
    assert.equal(registry.forRoot(ROOT_ID)?.id, w.id);
    assert.equal(registry.forRoot("fedcba9876543210"), null);
    assert.deepEqual(registry.detachRoot(ROOT_ID), [w.id]);
    assert.equal(registry.forRoot(ROOT_ID), null);
    assert.deepEqual(registry.detachRoot(ROOT_ID), []);
  });

  it("LF45 pageIdOf answers the id served for a rel, or null", async () => {
    const { open, folder } = rig();
    const registry = open();
    const w = await registry.attach({ dir: folder("repo", { "a.omd": "# A\n" }), name: "repo", rootId: ROOT_ID });
    const id = registry.store(w.id).list()[0]._id;
    assert.equal(registry.pageIdOf(w.id, "a.omd"), id);
    assert.equal(registry.pageIdOf(w.id, "b.omd"), null);
    assert.equal(registry.pageIdOf("nope", "a.omd"), null);
  });
});

describe("a folder workspace whose folder moved (ADR 0100 LF46, LF18)", () => {
  it("LF46 a vanished folder is listed missing, opens no store and comes back at the same path", async () => {
    const { home, open, folder } = rig();
    const dir = folder("repo", { "a.omd": "# A\n" });
    const registry = open();
    const w = await registry.attach({ dir, name: "repo", rootId: ROOT_ID });
    fs.renameSync(dir, path.join(home, "moved"));
    const reopened = open();
    assert.equal(external(reopened)[0].settings.missing, true);
    assert.equal(reopened.store(w.id), null);
    assert.equal(reopened.stores().includes(null), false);
    assert.equal(reopened.stores().length, 1);
    fs.renameSync(path.join(home, "moved"), dir);
    assert.equal(external(reopened)[0].settings.missing, false);
  });

  it("LF46 a folder replaced by a link elsewhere is missing, never the link's target", async () => {
    const { home, open, folder } = rig();
    const dir = folder("repo", { "a.omd": "# A\n" });
    const elsewhere = folder("elsewhere", { "secret.omd": "# S\n" });
    const registry = open();
    const w = await registry.attach({ dir, name: "repo", rootId: ROOT_ID });
    fs.rmSync(dir, { recursive: true });
    fs.symlinkSync(elsewhere, dir);
    const reopened = open();
    assert.equal(external(reopened)[0].settings.missing, true);
    assert.equal(reopened.store(w.id), null);
    assert.equal(reopened.pageIdOf(w.id, "secret.omd"), null);
  });
});

describe("the first start's workspace (asap #254)", () => {
  it("goes to firstBase and writes nothing under base; a workspace the owner creates goes to base", () => {
    const r = rig();
    const base = path.join(r.home, "Documents", "ASAP");
    const firstBase = path.join(r.home, "ASAP");
    const registry = openRegistry({ configPath: r.configPath, base, firstBase, ownerId: "u1", codec, trash: async () => {} });
    const [first] = registry.list();
    assert.equal(first.settings.localFolder, path.join(firstBase, "My workspace"));
    assert.equal(fs.existsSync(path.join(r.home, "Documents")), false);
    const made = registry.create({ name: "Notes" });
    assert.equal(made.settings.localFolder, path.join(base, "Notes"));
  });

  it("with no firstBase the first workspace still goes to base, as before", () => {
    const r = rig();
    const [first] = r.open().list();
    assert.equal(first.settings.localFolder, path.join(r.home, "Documents", "ASAP", "My workspace"));
  });
});
