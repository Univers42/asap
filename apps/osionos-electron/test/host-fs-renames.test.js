"use strict";
// Rename inside one "This computer" root (ruling 2026-12-13 disk file tabs, amendment D): the new name
// stays in the same folder and never replaces one (LF53); LF49-LF51, LF54 and LF55 hold at both ends.
const { describe, it, beforeEach, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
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

describe("Rename inside a This computer root (LF53)", { skip: process.platform === "win32" && "Windows is off this round (LF23)" }, () => {
  let createFsSessions, fsOps, dir, roots, asked, answer, sessions, id;
  const open = (extra = {}) => createFsSessions({
    roots, chooseFolder: async () => null, isFocused: () => true, isLive: () => true,
    confirmSensitive: async (box) => { asked.push(box); return answer(box); },
    ...extra,
  });
  const reopen = (extra) => { sessions = open(extra); id = sessions.hello("1:1"); };
  const rename = (rel, to, overwrite = false) => sessions.call(id, "1:1", { op: "rename", root: ID_A, rel, to, overwrite });
  const at = (rel) => path.join(dir, rel);
  const has = (rel) => fs.lstatSync(at(rel), { throwIfNoEntry: false }) !== undefined;
  const write = (rel, text = rel) => { fs.mkdirSync(path.dirname(at(rel)), { recursive: true }); fs.writeFileSync(at(rel), text); };
  const asWorkspace = { forRoot: (rootId) => (rootId === ID_A ? { id: "w1" } : null) };

  beforeEach(async () => {
    ({ createFsSessions } = await import(pathToFileURL(modulePath).href));
    fsOps = await import(pathToFileURL(opsPath).href);
    dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "host-fs-renames-")));
    made.push(dir);
    write("a/x");
    fs.mkdirSync(at("b"));
    roots = fakeRoots({ [ID_A]: dir });
    roots.edits.add(ID_A);
    asked = [];
    answer = () => true;
    reopen();
  });

  it("LF53 renames a/x to a/y in place and names the new rel, with no box", async () => {
    assert.deepEqual(await rename("a/x", "a/y"), { ok: true, rel: "a/y" });
    assert.equal(fs.readFileSync(at("a/y"), "utf8"), "a/x");
    assert.ok(!has("a/x"));
    assert.deepEqual(await rename("a", "c"), { ok: true, rel: "c" });
    assert.ok(fs.statSync(at("c/y")).isFile());
    assert.deepEqual(asked, []);
  });

  it("LF53 answers a missing source NotFound and creates nothing", async () => {
    assert.deepEqual(await rename("a/gone", "a/y"), { error: "NotFound" });
    assert.ok(!has("a/y"));
  });

  it("LF53 refuses a new name in another folder Unsupported, so a rename never moves anything", async () => {
    for (const to of ["b/x", "y", "a/b/x"]) assert.deepEqual(await rename("a/x", to), { error: "Unsupported" }, to);
    assert.ok(has("a/x") && !has("b/x") && !has("y"));
  });

  it("LF53 answers a taken name AlreadyExists and replaces nothing, a file or a folder", async () => {
    write("a/y", "kept");
    fs.mkdirSync(at("a/d"));
    const before = fs.lstatSync(at("a/x"));
    assert.deepEqual(await rename("a/x", "a/y"), { error: "AlreadyExists" });
    assert.deepEqual(await rename("a/x", "a/d"), { error: "AlreadyExists" });
    assert.deepEqual(await rename("a/d", "a/y"), { error: "AlreadyExists" });
    assert.equal(fs.readFileSync(at("a/y"), "utf8"), "kept");
    assert.equal(fs.lstatSync(at("a/x")).ino, before.ino);
    assert.ok(fs.statSync(at("a/d")).isDirectory());
  });

  it("LF49 answers overwrite:true Unsupported and leaves the taken name", async () => {
    write("a/y", "kept");
    assert.deepEqual(await rename("a/x", "a/y", true), { error: "Unsupported" });
    assert.deepEqual(await rename("a/x", "a/z", true), { error: "Unsupported" });
    assert.equal(fs.readFileSync(at("a/y"), "utf8"), "kept");
    assert.ok(has("a/x") && !has("a/z"));
  });

  it("LF49 refuses '', '.' and 'a/..' at either end, sent straight to the session layer", async () => {
    for (const rel of ["", ".", "a/..", "./a"]) assert.deepEqual(await rename(rel, "z"), { error: "PermissionDenied" }, rel);
    assert.deepEqual(await rename("a/..", "a/z"), { error: "PermissionDenied" });
    for (const to of ["a/.", "a/..", "a/", "a/./y"]) assert.deepEqual(await rename("a/x", to), { error: "PermissionDenied" }, to);
    assert.ok(has("a/x") && has("b"));
  });

  it("LF49 stays read-only on Windows and in a folder whose owner did not allow edits", async () => {
    reopen({ platform: "win32" });
    assert.deepEqual(await rename("a/x", "a/y"), { error: "ReadOnly" });
    reopen();
    roots.edits.delete(ID_A);
    assert.deepEqual(await rename("a/x", "a/y"), { error: "ReadOnly" });
    assert.ok(has("a/x") && !has("a/y"));
  });

  it("LF49 reads allowEdits fresh at commit: a flip after the box answer gives ReadOnly", async () => {
    write("a/.envrc");
    answer = () => { roots.edits.delete(ID_A); return true; };
    assert.deepEqual(await rename("a/.envrc", "a/env"), { error: "ReadOnly" });
    assert.ok(has("a/.envrc") && !has("a/env"));
  });

  it("LF51 refuses a .git at either end with why git, by name, and where a link leads", async () => {
    write(".git/HEAD");
    write("repo/src/.git/HEAD");
    fs.symlinkSync(at(".git"), at("hidden"));
    assert.deepEqual(await rename(".git", "git"), { error: "PermissionDenied", why: "git" });
    assert.deepEqual(await rename("a/x", "a/.git"), { error: "PermissionDenied", why: "git" });
    assert.deepEqual(await rename(".git/HEAD", ".git/H"), { error: "PermissionDenied", why: "git" });
    assert.deepEqual(await rename("hidden/HEAD", "hidden/H"), { error: "PermissionDenied" });
    assert.deepEqual(await rename("repo", "code"), { error: "PermissionDenied", why: "git" });
    assert.ok(has(".git/HEAD") && has("repo/src/.git/HEAD") && has("a/x"));
  });

  it("LF51 refuses an entry that is or holds another root or a workspace folder, read fresh", async () => {
    fs.mkdirSync(at("outer/inner"), { recursive: true });
    roots.map.set(ID_B, at("outer/inner"));
    assert.deepEqual(await rename("outer", "other"), { error: "PermissionDenied" });
    assert.deepEqual(await rename("outer/inner", "outer/in2"), { error: "PermissionDenied" });
    roots.map.delete(ID_B);
    roots.claimed.push(at("outer"));
    assert.deepEqual(await rename("outer", "other"), { error: "PermissionDenied" });
    assert.ok(has("outer/inner") && !has("other"));
  });

  it("LF54 in a workspace root refuses a .omd at either end, a folder holding one, or with a sibling <name>.omd", async () => {
    reopen({ workspaces: asWorkspace });
    write("p.OMD");
    write("docs/n.omd");
    write("pics/cat.png");
    write("pics.omd");
    assert.deepEqual(await rename("p.OMD", "p.txt"), { error: "ReadOnly", why: "page" });
    assert.deepEqual(await rename("a/x", "a/x.omd"), { error: "ReadOnly", why: "page" });
    assert.deepEqual(await rename("docs", "notes"), { error: "ReadOnly", why: "page" });
    assert.deepEqual(await rename("pics", "photos"), { error: "ReadOnly", why: "page" });
    write("lone.Omd");
    assert.deepEqual(await rename("b", "lone"), { error: "ReadOnly", why: "page" });
    assert.deepEqual(await rename("a/x", "a/y"), { ok: true, rel: "a/y" });
    reopen();
    assert.deepEqual(await rename("docs", "notes"), { ok: true, rel: "notes" });
  });

  it("LF54 LF58 refuses a folder past 10 000 entries and leaves its name", async () => {
    fs.mkdirSync(at("big"));
    for (let index = 0; index < 10_001; index += 1) fs.writeFileSync(at(`big/${index}`), "");
    assert.deepEqual(await rename("big", "huge"), { error: "TooLarge", why: "too-large" });
    assert.ok(has("big/10000") && !has("huge"));
  });

  it("LF55 asks main's own box once for both ends, files and folders, and a no changes nothing", async () => {
    fs.mkdirSync(at("hooks"));
    write(".github/workflows/ci.yml");
    answer = () => false;
    assert.deepEqual(await rename("hooks", ".husky"), { error: "PermissionDenied" });
    assert.deepEqual(await rename(".github/workflows/ci.yml", ".github/workflows/ci2.yml"), { error: "PermissionDenied" });
    assert.ok(has("hooks") && !has(".husky") && has(".github/workflows/ci.yml"));
    assert.deepEqual(asked, [
      { label: "~/aa", name: "hooks", folder: true, newName: ".husky" },
      { label: "~/aa", name: ".github/workflows/ci.yml", newName: "ci2.yml" },
    ]);
    answer = () => true;
    assert.deepEqual(await rename("hooks", ".husky"), { ok: true, rel: ".husky" });
    assert.equal(asked.length, 3);
  });

  it("LF50 runs a rename, a move and a new folder one at a time per root", async () => {
    let running = 0;
    let most = 0;
    const oneAtATime = (op) => async (...args) => {
      running += 1;
      most = Math.max(most, running);
      await new Promise((done) => setTimeout(done, 5));
      try { await op(...args); } finally { running -= 1; }
    };
    reopen({ ops: { ...fsOps, mkdir: oneAtATime(fsOps.mkdir), rename: oneAtATime(fsOps.rename) } });
    write("d");
    write("e");
    const answers = await Promise.all([
      rename("a/x", "a/y"),
      sessions.call(id, "1:1", { op: "move", root: ID_A, rel: "d", toDir: "b" }),
      sessions.call(id, "1:1", { op: "mkdir", root: ID_A, rel: "c" }),
      rename("e", "e2"),
    ]);
    assert.deepEqual(answers, [{ ok: true, rel: "a/y" }, { ok: true, rel: "b/d" }, { ok: true }, { ok: true, rel: "e2" }]);
    assert.equal(most, 1);
    assert.ok(has("a/y") && has("b/d") && has("c") && has("e2"));
  });
});
