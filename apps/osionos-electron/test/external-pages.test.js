"use strict";
// groot ADR 0100: a "This computer" folder served as a workspace of its own .omd files. The store
// writes nothing until the app's first write (LF42), refuses to save a body it would change
// (LF43), never carries a code folder along with a page (LF44), stops scanning past its caps
// (LF41) and keeps every name it writes inside the folder (LF48).
// Needs the bundled codec: CODEC_DEPS=<dir> node native/build-codec.mjs
const { describe, it, before, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const { treeHash } = require("./tree-hash");
const NATIVE = path.join(__dirname, "..", "native");
const load = (file) => import(pathToFileURL(path.join(NATIVE, file)).href);
let codec, openWorkspace, externalRules, derivedId, portableName;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-8[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
before(async () => {
  codec = await load(path.join(".generated", "omdCodec.mjs"));
  ({ openWorkspace } = await load("pageFiles.mjs"));
  ({ externalRules, derivedId } = await load("externalPages.mjs"));
  ({ portableName } = await load("workspaceFs.mjs"));
});
// Some of these folders hold tens of thousands of files (the LF41 caps); left behind, a few runs
// use up /tmp's inodes.
const made = [];
const tempDir = (prefix) => { const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix)); made.push(dir); return dir; };
after(() => { for (const dir of made) fs.rmSync(dir, { recursive: true, force: true }); });
function rig({ cap, confirmTrashFolder } = {}) {
  const root = tempDir("asap-external-");
  const trashed = [];
  const trash = async (abs) => { trashed.push(path.relative(root, abs)); fs.rmSync(abs, { recursive: true }); };
  const open = () => openWorkspace({ root, workspaceId: "w1", ownerId: "u1", codec, trash,
    external: externalRules({ root, workspaceId: "w1", codec, confirmTrashFolder, ...(cap ? { cap } : {}) }) });
  const put = (rel, text) => { fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true }); fs.writeFileSync(path.join(root, rel), text); };
  return { root, open, put, trashed };
}
const tree = treeHash;
const refusal = (body) => (e) => { assert.equal(e.status, 409); assert.deepEqual(e.body, body); return true; };

describe("an external workspace writes nothing until the app writes (ADR 0100 LF42)", () => {
  it("LF42 serves 500 id-less files under derived ids and changes no file at attach or listing", () => {
    const { root, open, put } = rig();
    for (let i = 0; i < 500; i += 1) put(`notes/n${i}.omd`, `# Note ${i}\n\nbody ${i}\n`);
    const before = tree(root, { mtimes: true });
    const store = open();
    store.reconcile();
    const rows = store.list();
    assert.equal(rows.length, 500);
    for (const row of rows) assert.match(row._id, UUID);
    assert.ok(rows.some((r) => r._id === derivedId("w1", "notes/n7.omd")));
    for (const row of rows.slice(0, 20)) store.get(row._id);
    assert.equal(tree(root, { mtimes: true }), before);
  });

  it("LF42 the first save writes only that file, under the id it was served with", () => {
    const { root, open, put } = rig();
    for (let i = 0; i < 5; i += 1) put(`n${i}.omd`, `body ${i}\n`);
    const store = open();
    const id = derivedId("w1", "n2.omd");
    const others = ["n0", "n1", "n3", "n4"].map((n) => fs.readFileSync(path.join(root, `${n}.omd`), "utf8"));
    store.patch(id, { content: [{ id: "b1", type: "paragraph", content: "edited" }] });
    assert.deepEqual(["n0", "n1", "n3", "n4"].map((n) => fs.readFileSync(path.join(root, `${n}.omd`), "utf8")), others);
    const saved = codec.splitFrontMatter(fs.readFileSync(path.join(root, "n2.omd"), "utf8"));
    assert.equal(saved.meta.id, id);
    assert.equal(open().get(id).content[0].content, "edited");
  });

  it("LF42 a rename before any save keeps the page's id", () => {
    const { root, open, put } = rig();
    put("Draft.omd", "draft body\n");
    const store = open();
    const id = derivedId("w1", "Draft.omd");
    store.patch(id, { title: "Final" });
    assert.ok(fs.existsSync(path.join(root, "Final.omd")));
    assert.equal(store.get(id).title, "Final");
    assert.equal(codec.splitFrontMatter(fs.readFileSync(path.join(root, "Final.omd"), "utf8")).meta.id, id);
  });
});

describe("an external page whose body a save would change is read-only (ADR 0100 LF43)", () => {
  const LOSSY = "Text with a note.[^1]\n\n[^1]: The note.\n";
  const EDITABLE = "See [the site][s].\n\n[s]: https://example.com\n";

  it("LF43 a lossy file is marked in the list row and in GET, and PATCH answers 409 lossy_file", () => {
    const { root, open, put } = rig();
    put("lossy.omd", LOSSY);
    const store = open();
    const id = derivedId("w1", "lossy.omd");
    assert.equal(store.list().find((r) => r._id === id).fileReadOnly, "lossy_file");
    assert.equal(store.get(id).fileReadOnly, "lossy_file");
    const before = tree(root);
    assert.throws(() => store.patch(id, { content: [] }), refusal({ error: "lossy_file" }));
    assert.throws(() => store.patch(id, { title: "Renamed" }), refusal({ error: "lossy_file" }));
    assert.equal(tree(root), before);
  });

  // The view tells an editable file of an attached folder from an own-workspace page by the key.
  it("LF43 a file that renders the same after a save stays editable, fileReadOnly null in row and GET", () => {
    const { open, put } = rig();
    put("links.omd", EDITABLE);
    const store = open();
    const id = derivedId("w1", "links.omd");
    assert.equal(store.list().find((r) => r._id === id).fileReadOnly, null);
    assert.equal(store.get(id).fileReadOnly, null);
    assert.equal(store.patch(id, { title: "Links" }).ok, true);
  });

  it("LF43 a page the app wrote, blocks kept in asap_content, stays editable", () => {
    const { open } = rig();
    const store = open();
    const { page } = store.create({ workspaceId: "w1", title: "Coloured", content: [{ id: "b1", type: "paragraph", content: "x", color: "red" }] });
    assert.equal(store.get(page._id).fileReadOnly, null);
  });

  // U6: the codec writes every bullet as `-` with a blank line between items, which renders as two
  // lists; the ruling expects this fixture editable, so this pins the codec gap, not the guard.
  it("LF43 `*` bullets are read-only until the codec keeps a list's marker (ruling expects editable: U6)", () => {
    const { open, put } = rig();
    put("bullets.omd", "* first\n- second\n");
    assert.equal(open().get(derivedId("w1", "bullets.omd")).fileReadOnly, "lossy_file");
  });

  it("LF43 an ASAP workspace (not external) never marks a page lossy_file", () => {
    const root = tempDir("asap-own-");
    fs.writeFileSync(path.join(root, "lossy.omd"), LOSSY);
    const store = openWorkspace({ root, workspaceId: "w1", ownerId: "u1", codec, trash: async () => {} });
    assert.equal(store.list()[0].fileReadOnly, null);
    assert.equal(store.get(store.list()[0]._id).fileReadOnly, null);
  });

  it("0o444 external and lossy files report os_read_only vs lossy_file and refuse PATCH", (t) => {
    if (process.platform === "win32" || process.getuid?.() === 0) return t.skip("chmod 0o444 does not block writes");
    const { root, open, put } = rig();
    put("locked.omd", EDITABLE);
    put("lossy-locked.omd", LOSSY);
    fs.chmodSync(path.join(root, "locked.omd"), 0o444);
    fs.chmodSync(path.join(root, "lossy-locked.omd"), 0o444);
    const store = open();
    const lockedId = derivedId("w1", "locked.omd");
    const lossyId = derivedId("w1", "lossy-locked.omd");
    assert.equal(store.list().find((r) => r._id === lockedId).fileReadOnly, "os_read_only");
    assert.equal(store.get(lockedId).fileReadOnly, "os_read_only");
    assert.equal(store.list().find((r) => r._id === lossyId).fileReadOnly, "lossy_file");
    assert.equal(store.get(lossyId).fileReadOnly, "lossy_file");
    const before = tree(root);
    assert.throws(() => store.patch(lockedId, { content: [] }), refusal({ error: "os_read_only" }));
    assert.throws(() => store.patch(lockedId, { title: "Renamed" }), refusal({ error: "os_read_only" }));
    assert.throws(() => store.patch(lossyId, { content: [] }), refusal({ error: "lossy_file" }));
    assert.equal(tree(root), before);
  });

  it("a 0444 id-less page still lists, read-only, file unchanged", (t) => {
    if (process.platform === "win32" || process.getuid?.() === 0) return t.skip("chmod does not block writes");
    const root = tempDir("asap-unstamped-");
    fs.writeFileSync(path.join(root, "locked.omd"), "body\n", { mode: 0o444 });
    const before = tree(root);
    const store = openWorkspace({ root, workspaceId: "w1", ownerId: "u1", codec });
    const [page] = store.list();
    assert.equal(page.fileReadOnly, "os_read_only");
    assert.equal(store.get(page._id).fileReadOnly, "os_read_only");
    assert.equal(tree(root), before);
  });
  it("0o444 own-workspace page reports os_read_only, refuses PATCH, and clears after chmod 0o644", (t) => {
    if (process.platform === "win32" || process.getuid?.() === 0) return t.skip("chmod 0o444 does not block writes");
    const root = tempDir("asap-own-ro-");
    const file = path.join(root, "own.omd");
    fs.writeFileSync(file, "---\nid: \"p1\"\ntitle: \"Own\"\n---\n\nbody\n");
    fs.chmodSync(file, 0o444);
    const store = openWorkspace({ root, workspaceId: "w1", ownerId: "u1", codec, trash: async () => {} });
    assert.equal(store.list()[0].fileReadOnly, "os_read_only");
    assert.equal(store.get("p1").fileReadOnly, "os_read_only");
    const before = tree(root);
    assert.throws(() => store.patch("p1", { content: [] }), refusal({ error: "os_read_only" }));
    assert.throws(() => store.patch("p1", { title: "Renamed" }), refusal({ error: "os_read_only" }));
    assert.equal(tree(root), before);
    fs.chmodSync(file, 0o644);
    assert.equal(store.get("p1").fileReadOnly, null);
    assert.equal(store.list()[0].fileReadOnly, null);
    assert.equal(store.patch("p1", { title: "Renamed" }).ok, true);
  });
});

describe("an external page never takes a folder of other files with it (ADR 0100 LF44)", () => {
  it("LF44 docs.omd beside docs/build.sh: delete and rename are refused and the tree is unchanged", async () => {
    const { root, open, put, trashed } = rig();
    put("docs.omd", "docs page\n");
    put("docs/build.sh", "echo hi\n");
    const store = open();
    const id = derivedId("w1", "docs.omd");
    const before = tree(root);
    await assert.rejects(store.remove(id), refusal({ error: "sibling_folder_not_pages" }));
    assert.throws(() => store.patch(id, { title: "Manual" }), refusal({ error: "sibling_folder_not_pages" }));
    assert.equal(tree(root), before);
    assert.deepEqual(trashed, []);
  });

  it("LF44 a page cannot be renamed onto a folder of other files", () => {
    const { root, open, put } = rig();
    put("a.omd", "a\n");
    put("src/main.c", "int main;\n");
    const store = open();
    const before = tree(root);
    assert.throws(() => store.patch(derivedId("w1", "a.omd"), { title: "src" }), refusal({ error: "sibling_folder_not_pages" }));
    assert.equal(tree(root), before);
  });

  it("LF44 a folder of pages is trashed only after the owner's yes in the box", async () => {
    const asked = [];
    let answer = false;
    const { root, open, put, trashed } = rig({ confirmTrashFolder: async (q) => { asked.push(q); return answer; } });
    put("docs.omd", "docs\n");
    put("docs/a.omd", "a\n");
    put("docs/deeper/b.omd", "b\n");
    const store = open();
    const id = derivedId("w1", "docs.omd");
    const before = tree(root);
    await assert.rejects(store.remove(id), refusal({ error: "sibling_folder_declined" }));
    assert.deepEqual(asked, [{ name: "docs", count: 2 }]);
    assert.equal(tree(root), before);
    answer = true;
    assert.equal((await store.remove(id)).ok, true);
    assert.deepEqual(trashed, ["docs.omd", "docs"]);
  });

  it("LF44 the default box answers no, and an empty folder goes without asking", async () => {
    const { root, open, put } = rig();
    put("docs.omd", "docs\n");
    put("docs/a.omd", "a\n");
    put("empty.omd", "e\n");
    fs.mkdirSync(path.join(root, "empty"));
    const store = open();
    await assert.rejects(store.remove(derivedId("w1", "docs.omd")), refusal({ error: "sibling_folder_declined" }));
    assert.equal((await store.remove(derivedId("w1", "empty.omd"))).ok, true);
    assert.equal(fs.existsSync(path.join(root, "empty")), false);
  });

  it("LF44 a linked sibling folder counts as other files", async () => {
    const { root, open, put } = rig({ confirmTrashFolder: async () => true });
    put("docs.omd", "docs\n");
    fs.symlinkSync(tempDir("asap-elsewhere-"), path.join(root, "docs"));
    await assert.rejects(open().remove(derivedId("w1", "docs.omd")), refusal({ error: "sibling_folder_not_pages" }));
  });
});

describe("an external workspace stops at its caps (ADR 0100 LF41)", () => {
  it("LF41 a first scan over the cap lists nothing and answers 409 with the counts", () => {
    const { open, put } = rig({ cap: { entries: 10, pages: 3 } });
    for (let i = 0; i < 5; i += 1) put(`p${i}.omd`, `${i}\n`);
    const store = open();
    assert.throws(() => store.list(), (e) => e.status === 409 && e.body.error === "workspace_too_large" && e.body.pages === 4);
    assert.equal(store.stale(), true);
  });

  it("LF41 a folder that grows over the cap keeps its pages, goes stale and reports no removal", () => {
    const { open, put } = rig({ cap: { entries: 10, pages: 5 } });
    for (let i = 0; i < 3; i += 1) put(`p${i}.omd`, `${i}\n`);
    const store = open();
    assert.equal(store.list().length, 3);
    assert.equal(store.stale(), false);
    for (let i = 0; i < 12; i += 1) put(`build/out${i}.o`, "x");
    store.invalidate();
    assert.equal(store.list().length, 3);
    assert.equal(store.stale(), true);
    assert.deepEqual(store.takeChanges(), { changed: [], removed: [] });
  });
});

describe("an external workspace keeps every name inside its folder (ADR 0100 LF48)", () => {
  it("LF48 titles .git, ../x and a/b create and rename only portable .omd files at the root", () => {
    const { root, open, put } = rig();
    put("start.omd", "s\n");
    const store = open();
    for (const title of [".git", "../x", "a/b"]) store.create({ workspaceId: "w1", title });
    store.patch(derivedId("w1", "start.omd"), { title: "../x" });
    const names = fs.readdirSync(root).sort();
    assert.ok(names.every((n) => !n.startsWith(".") && n.endsWith(".omd") && !n.includes("/")), names.join(","));
    for (const title of [".git", "../x", "a/b"]) assert.ok(names.includes(`${portableName(title)}.omd`), title);
    assert.equal(fs.existsSync(path.join(root, "..", "x.omd")), false);
  });

  it("LF48 a linked notes.omd is never listed", () => {
    const { root, open, put } = rig();
    const secret = path.join(tempDir("asap-secret-"), "config");
    fs.writeFileSync(secret, "Host *\n");
    fs.symlinkSync(secret, path.join(root, "notes.omd"));
    put("real.omd", "r\n");
    assert.deepEqual(open().list().map((r) => r._id), [derivedId("w1", "real.omd")]);
  });

  it("LF48 a hard-linked outside file is unchanged after a save", () => {
    const { root, open } = rig();
    const outside = path.join(tempDir("asap-outside-"), "shared.omd");
    fs.writeFileSync(outside, "shared body\n");
    fs.linkSync(outside, path.join(root, "shared.omd"));
    open().patch(derivedId("w1", "shared.omd"), { content: [{ id: "b1", type: "paragraph", content: "changed" }] });
    assert.equal(fs.readFileSync(outside, "utf8"), "shared body\n");
    assert.match(fs.readFileSync(path.join(root, "shared.omd"), "utf8"), /changed/);
  });
});
