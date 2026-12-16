"use strict";
// Delete inside one "This computer" root (ruling 2026-12-13 disk file tabs, amendment D, LF56-LF59;
// machines-writes MW3): the entry goes to the injected Trash or stays where it is, never a permanent
// delete. The Trash here is a folder under TMPDIR, and every rm, unlink and rmdir throws while a test runs.
const { describe, it, beforeEach, afterEach, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const { syncBuiltinESMExports } = require("node:module");
const os = require("node:os");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const { fakeRoots } = require("./fake-roots");

const modulePath = path.join(__dirname, "..", "native", "hostFsSessions.mjs");
const opsPath = path.join(__dirname, "..", "native", ".generated", "hostfs", "fs-ops.mjs");
const ID_A = "a".repeat(16);
const ID_B = "c".repeat(16);
const made = [];
after(() => { for (const dir of made) fs.rmSync(dir, { recursive: true, force: true }); });

// LF56: no path may reach a permanent delete. The fs functions are swapped on the shared builtin, so
// the ESM named imports main uses see the throwing copies too.
const PERMANENT = [[fs.promises, ["rm", "unlink", "rmdir"]], [fs, ["rm", "unlink", "rmdir"]]];
const saved = PERMANENT.map(([where, names]) => names.map((name) => where[name]));
function forbidPermanentDeletes() {
  for (const [where, names] of PERMANENT) {
    for (const name of names) where[name] = () => { throw new Error(`permanent delete reached: ${name}`); };
  }
  syncBuiltinESMExports();
}
function allowPermanentDeletes() {
  PERMANENT.forEach(([where, names], at) => names.forEach((name, index) => { where[name] = saved[at][index]; }));
  syncBuiltinESMExports();
}

describe("Delete to the Trash inside a This computer root (LF56-LF59, MW3)", { skip: process.platform === "win32" && "Windows is off this round (LF23)" }, () => {
  let createFsSessions, fsOps, dir, bin, roots, asked, answer, trashed, trashOf, sessions, id;
  const throwing = () => { throw new Error("the Connector's remove was reached"); };
  const open = (extra = {}) => createFsSessions({
    roots, chooseFolder: async () => null, isFocused: () => true, isLive: () => true,
    ops: { ...fsOps, remove: throwing },
    confirmDelete: async (box) => { asked.push(box); return answer(box); },
    trash: (abs) => trashOf(abs),
    ...extra,
  });
  const reopen = (extra) => { sessions = open(extra); id = sessions.hello("1:1"); };
  const remove = (rel, recursive = false) => sessions.call(id, "1:1", { op: "delete", root: ID_A, rel, recursive });
  const at = (rel) => path.join(dir, rel);
  const has = (rel) => fs.lstatSync(at(rel), { throwIfNoEntry: false }) !== undefined;
  const write = (rel, text = rel) => { fs.mkdirSync(path.dirname(at(rel)), { recursive: true }); fs.writeFileSync(at(rel), text); };
  const inBin = (name) => fs.readdirSync(bin).includes(name);
  const asWorkspace = { forRoot: (rootId) => (rootId === ID_A ? { id: "w1" } : null) };

  beforeEach(async () => {
    ({ createFsSessions } = await import(pathToFileURL(modulePath).href));
    fsOps = await import(pathToFileURL(opsPath).href);
    dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "host-fs-deletes-")));
    bin = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "host-fs-trash-")));
    made.push(dir, bin);
    write("a/x");
    write("src/one");
    write("src/two");
    write("src/deep/three");
    roots = fakeRoots({ [ID_A]: dir });
    roots.edits.add(ID_A);
    asked = [];
    answer = () => true;
    trashed = [];
    trashOf = async (abs) => { trashed.push(abs); await fs.promises.rename(abs, path.join(bin, path.basename(abs))); };
    reopen();
    forbidPermanentDeletes();
  });
  afterEach(allowPermanentDeletes);

  it("LF56 LF57 moves a file to the Trash after main's own box names it, and answers deleted", async () => {
    assert.deepEqual(await remove("a/x"), { ok: true, deleted: true });
    assert.deepEqual(asked, [{ label: "~/aa", name: "x" }]);
    assert.deepEqual(trashed, [at("a/x")]);
    assert.ok(!has("a/x") && inBin("x"));
    assert.equal(fs.readFileSync(path.join(bin, "x"), "utf8"), "a/x");
  });

  it("LF57 LF58 names a folder with the exact count it walked, and moves all of it", async () => {
    assert.deepEqual(await remove("src", true), { ok: true, deleted: true });
    assert.deepEqual(asked, [{ label: "~/aa", name: "src", folder: true, count: 4 }]);
    assert.ok(!has("src") && fs.existsSync(path.join(bin, "src", "deep", "three")));
  });

  it("answers a folder sent without recursive IsADirectory, before any box", async () => {
    assert.deepEqual(await remove("src"), { error: "IsADirectory" });
    assert.deepEqual(asked, []);
    assert.ok(has("src/one"));
  });

  it("LF57 a no leaves the disk unchanged and is not an error; a box that cannot open answers Interrupted", async () => {
    answer = () => false;
    assert.deepEqual(await remove("a/x"), { ok: true, deleted: false });
    reopen({ isFocused: () => false });
    assert.deepEqual(await remove("a/x"), { error: "Interrupted" });
    assert.deepEqual(trashed, []);
    assert.ok(has("a/x"));
  });

  it("MW3 LF61(v) refuses a link, to a file outside or a folder inside, and never hands it to the Trash", async () => {
    const outside = path.join(bin, "..", `${path.basename(bin)}-target`);
    fs.writeFileSync(outside, "kept");
    made.push(outside);
    fs.symlinkSync(outside, at("out"));
    fs.symlinkSync(at("src"), at("a/in"));
    assert.deepEqual(await remove("out"), { error: "Unsupported", why: "link" });
    assert.deepEqual(await remove("a/in", true), { error: "Unsupported", why: "link" });
    assert.deepEqual([asked, trashed], [[], []]);
    assert.equal(fs.readFileSync(outside, "utf8"), "kept");
    assert.ok(fs.lstatSync(at("out")).isSymbolicLink() && has("src/one"));
  });

  it("MW3 a Trash that refuses, or answers yet leaves the item, is Io no-trash and the item stays", async () => {
    trashOf = async () => { throw new Error("no Trash on this mount"); };
    assert.deepEqual(await remove("a/x"), { error: "Io", why: "no-trash" });
    trashOf = async () => {};
    assert.deepEqual(await remove("a/x"), { error: "Io", why: "no-trash" });
    assert.equal(fs.readFileSync(at("a/x"), "utf8"), "a/x");
  });

  it("MW3 with no Trash given refuses every delete Io no-trash, before any box", async () => {
    reopen({ trash: undefined });
    assert.deepEqual(await remove("a/x"), { error: "Io", why: "no-trash" });
    assert.deepEqual(asked, []);
    assert.ok(has("a/x"));
  });

  it("LF61(iii) LF58 refuses a .git by name, a folder holding one anywhere, and a link into one", async () => {
    write(".git/HEAD");
    write("repo/lib/.Git/HEAD");
    fs.symlinkSync(at(".git"), at("hidden"));
    assert.deepEqual(await remove(".git", true), { error: "PermissionDenied", why: "git" });
    assert.deepEqual(await remove(".git/HEAD"), { error: "PermissionDenied", why: "git" });
    assert.deepEqual(await remove("repo", true), { error: "PermissionDenied", why: "git" });
    assert.deepEqual(await remove("hidden/HEAD"), { error: "PermissionDenied" });
    assert.deepEqual([asked, trashed], [[], []]);
    assert.ok(has(".git/HEAD") && has("repo/lib/.Git/HEAD"));
  });

  it("LF49 refuses the root by any spelling, on Windows, and where edits are off or turned off after the box", async () => {
    for (const rel of ["", ".", "a/..", "./a", "a/", "a/./x"]) {
      assert.deepEqual(await remove(rel, true), { error: "PermissionDenied" }, JSON.stringify(rel));
    }
    reopen({ platform: "win32" });
    assert.deepEqual(await remove("a/x"), { error: "ReadOnly" });
    reopen();
    roots.edits.delete(ID_A);
    assert.deepEqual(await remove("a/x"), { error: "ReadOnly" });
    roots.edits.add(ID_A);
    answer = () => { roots.edits.delete(ID_A); return true; };
    assert.deepEqual(await remove("a/x"), { error: "ReadOnly" });
    assert.deepEqual(trashed, []);
    assert.ok(has("a/x") && has("src/one"));
  });

  it("LF51 refuses an entry that is or holds another root or a workspace folder, read fresh", async () => {
    fs.mkdirSync(at("outer/inner"), { recursive: true });
    roots.map.set(ID_B, at("outer/inner"));
    assert.deepEqual(await remove("outer", true), { error: "PermissionDenied" });
    assert.deepEqual(await remove("outer/inner", true), { error: "PermissionDenied" });
    roots.map.delete(ID_B);
    roots.claimed.push(at("outer"));
    assert.deepEqual(await remove("outer", true), { error: "PermissionDenied" });
    assert.deepEqual(trashed, []);
    assert.ok(has("outer/inner"));
  });

  it("LF54 LF58 in a workspace root refuses a page, a folder holding one, or a folder beside its own page", async () => {
    reopen({ workspaces: asWorkspace });
    write("p.OMD");
    write("docs/n.omd");
    write("pics/cat.png");
    write("pics.omd");
    assert.deepEqual(await remove("p.OMD"), { error: "ReadOnly", why: "page" });
    assert.deepEqual(await remove("docs", true), { error: "ReadOnly", why: "page" });
    assert.deepEqual(await remove("pics", true), { error: "ReadOnly", why: "page" });
    assert.deepEqual(trashed, []);
    assert.deepEqual(await remove("a/x"), { ok: true, deleted: true });
    reopen();
    assert.deepEqual(await remove("docs", true), { ok: true, deleted: true });
  });

  it("LF58 refuses a folder past 10 000 entries before any box", async () => {
    fs.mkdirSync(at("big"));
    for (let index = 0; index < 10_001; index += 1) fs.writeFileSync(at(`big/${index}`), "");
    assert.deepEqual(await remove("big", true), { error: "TooLarge", why: "too-large" });
    assert.deepEqual([asked, trashed], [[], []]);
    assert.ok(has("big/10000"));
  });

  it("LF59 answers Conflict and trashes nothing when the entry changed while the box was open", async () => {
    answer = () => { fs.renameSync(at("a/x"), at("a/old")); write("a/x", "new"); return true; };
    assert.deepEqual(await remove("a/x"), { error: "Conflict" });
    answer = () => { fs.renameSync(at("a/x"), at("a/old2")); fs.mkdirSync(at("a/x")); return true; };
    assert.deepEqual(await remove("a/x"), { error: "Conflict" });
    // Removed and written again: ext4 hands the new file the same inode number, so (dev, ino) alone matched.
    fs.rmSync(at("a/x"), { recursive: true });
    write("a/x", "first");
    answer = () => { fs.rmSync(at("a/x")); write("a/x", "second"); return true; };
    assert.deepEqual(await remove("a/x"), { error: "Conflict" });
    assert.deepEqual(trashed, []);
    assert.ok(has("a/x") && has("a/old") && has("a/old2"));
  });

  it("LF50 a rename of a racing a delete of a/x leaves one consistent tree", async () => {
    let running = 0;
    let most = 0;
    const oneAtATime = (op) => async (...args) => {
      running += 1;
      most = Math.max(most, running);
      await new Promise((done) => setTimeout(done, 5));
      try { return await op(...args); } finally { running -= 1; }
    };
    trashOf = oneAtATime(async (abs) => { trashed.push(abs); await fs.promises.rename(abs, path.join(bin, path.basename(abs))); });
    reopen({ ops: { ...fsOps, remove: throwing, rename: oneAtATime(fsOps.rename) } });
    const [deleted, renamed] = await Promise.all([
      remove("a/x"),
      sessions.call(id, "1:1", { op: "rename", root: ID_A, rel: "a", to: "b", overwrite: false }),
    ]);
    assert.deepEqual(renamed, { ok: true, rel: "b" });
    assert.equal(most, 1);
    assert.ok(!has("a") && has("b"));
    if (deleted.ok) assert.ok(!has("b/x") && inBin("x"));
    else assert.ok(has("b/x") && !inBin("x") && ["NotFound", "Conflict"].includes(deleted.error), JSON.stringify(deleted));
  });
});
