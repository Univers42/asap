"use strict";
// groot ADR 0100 through app://files/api/fs: a served folder becomes a workspace only after the
// owner's yes in main's own box (LF40), the folder view names the page a file is (LF45), a
// removed folder detaches its workspace (LF46), and the folder view takes no .omd save in a
// workspace root, edits allowed or not (LF39).
// Needs the bundled codec: CODEC_DEPS=<dir> node native/build-codec.mjs
const { describe, it, before, beforeEach, afterEach } = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const { treeHash } = require("./tree-hash");

const NATIVE = path.join(__dirname, "..", "native");
const ROOT = "a".repeat(16);
const OTHER = "b".repeat(16);
let codec, openRegistry, createFsSessions, createFsApi;

before(async () => {
  const load = (file) => import(pathToFileURL(path.join(NATIVE, file)).href);
  codec = await load(path.join(".generated", "omdCodec.mjs"));
  ({ openRegistry } = await load("localWorkspaces.mjs"));
  ({ createFsSessions } = await load("hostFsSessions.mjs"));
  ({ createFsApi } = await load("hostFsApi.mjs"));
});

// The roots side as hostRoots answers it; `refusals` stands in for its LF39 overlap rules.
function fakeRoots(dirs) {
  const map = new Map(Object.entries(dirs));
  const edits = new Set();
  const refusals = new Map();
  return {
    map, edits, refusals,
    list: async () => [...map.keys()].map((id) => ({ id, label: `~/${path.basename(map.get(id))}`, missing: false, allowEdits: edits.has(id) })),
    resolve: async (id) => map.get(id) ?? null,
    access: async (id) => (map.has(id) ? { real: map.get(id), allowEdits: edits.has(id) } : null),
    describe: async (id) => (map.has(id) ? { label: `~/${path.basename(map.get(id))}`, path: map.get(id), allowEdits: edits.has(id) } : null),
    allowEdits: async (id) => { edits.add(id); },
    remove: async (id) => map.delete(id),
    workspaceRefusal: async (id) => (map.has(id) ? refusals.get(id) ?? null : "not a served folder"),
  };
}

function deferred() {
  let resolve;
  const promise = new Promise((done) => { resolve = done; });
  return { promise, resolve };
}

const sha = (text) => crypto.createHash("sha256").update(text).digest("hex");

describe("folder-as-workspace ops (ADR 0100)", { skip: process.platform === "win32" && "Windows is off this round (LF23)" }, () => {
  let home, dir, configPath, registry, roots, asked, answer, sessions, id;
  const config = () => (fs.existsSync(configPath) ? fs.readFileSync(configPath, "utf8") : null);
  const open = (extra = {}) => createFsSessions({
    roots, workspaces: registry, chooseFolder: async () => null, isFocused: () => true, isLive: () => true,
    confirmWorkspace: async (box) => { asked.push(box); return answer(); },
    ...extra,
  });
  const call = (request) => sessions.call(id, "1:1", request);

  beforeEach(() => {
    home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "host-fs-workspaces-")));
    dir = path.join(home, "notes");
    fs.mkdirSync(path.join(dir, "sub"), { recursive: true });
    fs.writeFileSync(path.join(dir, "a.omd"), "# A\n\nalpha\n");
    fs.writeFileSync(path.join(dir, "readme.md"), "# readme\n");
    configPath = path.join(home, "userData", "workspaces.json");
    registry = openRegistry({ configPath, base: path.join(home, "Documents", "ASAP"), ownerId: "u1", codec, trash: async () => {} });
    roots = fakeRoots({ [ROOT]: dir });
    asked = [];
    answer = () => true;
    sessions = open();
    id = sessions.hello("1:1");
  });

  // The LF41 caps test fills its folder with 51 000 files; left behind, a few runs use up /tmp's inodes.
  afterEach(() => fs.rmSync(home, { recursive: true, force: true }));

  it("LF40 asks main's own box with the folder's label and path, then attaches it", async () => {
    const reply = await call({ op: "asWorkspace", root: ROOT });
    assert.deepEqual(asked, [{ label: "~/notes", path: dir }]);
    assert.equal(reply.ok, true);
    const w = registry.list().find((x) => x.id === reply.workspaceId);
    assert.equal(w.settings.localFolder, dir);
    assert.equal(w.settings.rootId, ROOT);
  });

  it("LF40 a yes tells every session the roots changed", async () => {
    const other = sessions.hello("1:2");
    await call({ op: "asWorkspace", root: ROOT });
    assert.ok(sessions.events(other, "1:2", 0).events.some((event) => event.op === "roots"));
  });

  it("LF45 the roots op marks a root with a workspace attached, and only that one", async () => {
    roots.map.set(OTHER, path.join(home, "other"));
    const keys = async () => (await call({ op: "roots" })).roots.map((root) => [root.id, root.workspace]);
    assert.deepEqual(await keys(), [[ROOT, undefined], [OTHER, undefined]]);
    await call({ op: "asWorkspace", root: ROOT });
    const listed = (await call({ op: "roots" })).roots;
    assert.equal(listed.find((root) => root.id === ROOT).workspace, true);
    assert.equal("workspace" in listed.find((root) => root.id === OTHER), false);
  });

  it("LF40 a no leaves the roots as they were, with no roots event", async () => {
    answer = () => false;
    await call({ op: "asWorkspace", root: ROOT });
    assert.equal(sessions.events(id, "1:1", 0).events.some((event) => event.op === "roots"), false);
  });

  for (const [why, no] of [["response 0", () => false], ["Escape", () => undefined]]) {
    it(`LF40 ${why} attaches nothing and leaves workspaces.json byte-identical`, async () => {
      answer = no;
      const before = config();
      assert.deepEqual(await call({ op: "asWorkspace", root: ROOT }), { ok: true, workspaceId: null, refused: "declined" });
      assert.equal(config(), before);
      assert.equal(registry.list().some((w) => w.settings.external), false);
    });
  }

  it("LF40 shares the one-box limiter: no workspace box while the edits box is open", async () => {
    const edits = deferred();
    sessions = open({ confirmEdits: () => edits.promise });
    id = sessions.hello("1:1");
    const pending = call({ op: "allowEdits", root: ROOT });
    assert.deepEqual(await call({ op: "asWorkspace", root: ROOT }), { ok: true, workspaceId: null, refused: "busy" });
    assert.deepEqual(asked, []);
    edits.resolve(false);
    await pending;
  });

  it("LF40 an attached root answers its workspace again, with no second box", async () => {
    const first = await call({ op: "asWorkspace", root: ROOT });
    assert.deepEqual(await call({ op: "asWorkspace", root: ROOT }), first);
    assert.equal(asked.length, 1);
  });

  for (const [reason, refused] of [["a workspace", "overlap"], ["ASAP's own folder", "overlap"], ["a system folder", "unavailable"], ["another root", "unavailable"], ["not a served folder", "unavailable"]]) {
    it(`LF40 answers "${reason}" as refused "${refused}", before any box`, async () => {
      roots.refusals.set(ROOT, reason);
      assert.deepEqual(await call({ op: "asWorkspace", root: ROOT }), { ok: true, workspaceId: null, refused });
      assert.deepEqual(asked, []);
    });
  }

  it("LF39 answers the registry's own overlap as refused overlap, and records nothing", async () => {
    roots.map.set(OTHER, path.join(dir, "sub"));
    await call({ op: "asWorkspace", root: OTHER });
    const before = config();
    assert.deepEqual(await call({ op: "asWorkspace", root: ROOT }), { ok: true, workspaceId: null, refused: "overlap" });
    assert.equal(config(), before);
  });

  it("LF40 answers unavailable for a root that is gone and in an edition with no workspaces", async () => {
    assert.deepEqual(await call({ op: "asWorkspace", root: OTHER }), { ok: true, workspaceId: null, refused: "unavailable" });
    sessions = open({ workspaces: null });
    id = sessions.hello("1:1");
    assert.deepEqual(await call({ op: "asWorkspace", root: ROOT }), { ok: true, workspaceId: null, refused: "unavailable" });
  });

  it("LF40 refuses a folder past the LF41 caps with the counts, and records nothing", async () => {
    for (let n = 0; n < 51; n += 1) {
      const sub = path.join(dir, `d${n}`);
      fs.mkdirSync(sub);
      for (let k = 0; k < 1000; k += 1) fs.writeFileSync(path.join(sub, `${k}.o`), "");
    }
    const before = config();
    const reply = await call({ op: "asWorkspace", root: ROOT });
    assert.deepEqual({ ...reply, counts: undefined }, { ok: true, workspaceId: null, refused: "too_large", counts: undefined });
    assert.ok(reply.counts.entries > 50000, JSON.stringify(reply.counts));
    assert.equal(config(), before);
  });

  it("LF40 the API passes asWorkspace {root} through and drops any other shape", async () => {
    const api = createFsApi({ sessions, frameOf: () => "1:1" });
    const post = (body) => api.handle(new Request("app://files/api/fs", { method: "POST", headers: { "content-type": "application/json", origin: "app://files" }, body: JSON.stringify(body) }));
    assert.deepEqual(await (await post({ op: "asWorkspace", session: id, root: ROOT })).json(), { ok: true, workspaceId: registry.list().find((w) => w.settings.external).id });
    assert.equal((await post({ op: "asWorkspace", session: id, root: ROOT, name: "x" })).status, 400);
    assert.equal((await post({ op: "asWorkspace", session: id, root: "../etc" })).status, 400);
  });

  describe("LF45 pageOf", () => {
    beforeEach(async () => { await call({ op: "asWorkspace", root: ROOT }); });

    it("LF45 names the page a workspace .omd file is", async () => {
      const [page] = registry.store(registry.list().find((w) => w.settings.external).id).list();
      assert.deepEqual(await call({ op: "pageOf", root: ROOT, rel: "a.omd" }), { ok: true, pageId: page._id });
    });

    it("LF45 answers no page for a non-page file, an unknown root, a link and a path that leaves the root", async () => {
      fs.symlinkSync(path.join(dir, "a.omd"), path.join(dir, "link.omd"));
      roots.map.set(OTHER, home);
      for (const [root, rel] of [[ROOT, "readme.md"], [ROOT, "missing.omd"], [OTHER, "notes/a.omd"], [ROOT, "link.omd"], [ROOT, "../notes/a.omd"]]) {
        assert.deepEqual(await call({ op: "pageOf", root, rel }), { ok: true, pageId: null }, `${root} ${rel}`);
      }
    });

    it("LF45 answers no page once the root no longer resolves to the workspace's folder", async () => {
      roots.map.set(ROOT, path.join(dir, "sub"));
      assert.deepEqual(await call({ op: "pageOf", root: ROOT, rel: "a.omd" }), { ok: true, pageId: null });
    });

    it("LF45 the API drops a bad pageOf shape", async () => {
      const api = createFsApi({ sessions, frameOf: () => "1:1" });
      const post = (body) => api.handle(new Request("app://files/api/fs", { method: "POST", headers: { "content-type": "application/json", origin: "app://files" }, body: JSON.stringify(body) }));
      assert.equal((await post({ op: "pageOf", session: id, root: ROOT, rel: "a.omd" })).status, 200);
      for (const bad of [{ root: ROOT }, { root: ROOT, rel: "" }, { root: ROOT, rel: "x".repeat(4097) }, { root: ROOT, rel: 3 }, { root: "zz", rel: "a.omd" }, { root: ROOT, rel: "a.omd", extra: 1 }]) {
        assert.equal((await post({ op: "pageOf", session: id, ...bad })).status, 400, JSON.stringify(bad).slice(0, 60));
      }
    });
  });

  describe("LF39 the folder view takes no .omd save in a workspace root", () => {
    const save = (rel, text, was) => ({
      op: "write", root: ROOT, rel, data: Buffer.from(text).toString("base64"), offset: 0, total: Buffer.byteLength(text),
      expect: sha(was), create: false, overwrite: true,
    });

    it("LF39 answers ReadOnly for .omd in any letter case though edits are allowed, and changes nothing", async () => {
      roots.edits.add(ROOT);
      fs.writeFileSync(path.join(dir, "B.OMD"), "# B\n");
      await call({ op: "asWorkspace", root: ROOT });
      const before = treeHash(dir);
      assert.deepEqual(await call(save("a.omd", "# mine\n", "# A\n\nalpha\n")), { error: "ReadOnly" });
      assert.deepEqual(await call(save("B.OMD", "# mine\n", "# B\n")), { error: "ReadOnly" });
      assert.equal(treeHash(dir), before);
      assert.deepEqual(await call(save("readme.md", "# mine\n", "# readme\n")), { ok: true, saved: 7 });
    });

    it("LF39 still saves an .omd in a root that is no workspace", async () => {
      roots.edits.add(ROOT);
      assert.deepEqual(await call(save("a.omd", "# mine\n", "# A\n\nalpha\n")), { ok: true, saved: 7 });
    });
  });

  it("LF46 removing the root detaches its workspace and leaves every file as it was", async () => {
    const { workspaceId } = await call({ op: "asWorkspace", root: ROOT });
    const before = treeHash(dir, { mtimes: true });
    assert.deepEqual(await call({ op: "removeRoot", root: ROOT }), { ok: true });
    assert.equal(registry.list().some((w) => w.id === workspaceId), false);
    assert.equal(treeHash(dir, { mtimes: true }), before);
  });
});
