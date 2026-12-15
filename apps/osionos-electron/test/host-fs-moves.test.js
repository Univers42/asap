"use strict";
// Move inside one "This computer" root (ruling 2026-12-13 disk file tabs, amendment E): main builds
// the target as toDir/basename(rel), "" names the top and only there (LF65); LF49-LF51, LF54 and LF55
// hold at both ends; a folder is walked first (LF66); a failed rename is a refusal, never a copy (LF67).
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

describe("Move inside a This computer root (LF65-LF67)", { skip: process.platform === "win32" && "Windows is off this round (LF23)" }, () => {
  let createFsSessions, fsOps, dir, roots, asked, answer, sessions, id;
  const open = (extra = {}) => createFsSessions({
    roots, chooseFolder: async () => null, isFocused: () => true, isLive: () => true,
    confirmSensitive: async (box) => { asked.push(box); return answer(box); },
    ...extra,
  });
  const reopen = (extra) => { sessions = open(extra); id = sessions.hello("1:1"); };
  const move = (rel, toDir) => sessions.call(id, "1:1", { op: "move", root: ID_A, rel, toDir });
  const at = (rel) => path.join(dir, rel);
  const has = (rel) => fs.lstatSync(at(rel), { throwIfNoEntry: false }) !== undefined;
  const write = (rel, text = rel) => { fs.mkdirSync(path.dirname(at(rel)), { recursive: true }); fs.writeFileSync(at(rel), text); };
  const asWorkspace = { forRoot: (rootId) => (rootId === ID_A ? { id: "w1" } : null) };

  beforeEach(async () => {
    ({ createFsSessions } = await import(pathToFileURL(modulePath).href));
    fsOps = await import(pathToFileURL(opsPath).href);
    dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "host-fs-moves-")));
    made.push(dir);
    write("a/x");
    fs.mkdirSync(at("b"));
    roots = fakeRoots({ [ID_A]: dir });
    roots.edits.add(ID_A);
    asked = [];
    answer = () => true;
    reopen();
  });

  it("LF65 moves a/x into b as b/x and names the new place, with no box", async () => {
    assert.deepEqual(await move("a/x", "b"), { ok: true, rel: "b/x" });
    assert.equal(fs.readFileSync(at("b/x"), "utf8"), "a/x");
    assert.ok(!has("a/x"));
    assert.deepEqual(asked, []);
  });

  it("LF65 takes toDir \"\" as the top of the folder, and a folder moves whole", async () => {
    assert.deepEqual(await move("a/x", ""), { ok: true, rel: "x" });
    assert.deepEqual(await move("a", "b"), { ok: true, rel: "b/a" });
    assert.ok(fs.statSync(at("b/a")).isDirectory());
  });

  it("LF65 answers a move into itself Unsupported, on realpaths, and leaves it in place", async () => {
    fs.mkdirSync(at("a/x2/y"), { recursive: true });
    fs.symlinkSync(at("a/x2"), at("into"));
    for (const toDir of ["a/x2", "a/x2/y", "into", "into/y"]) {
      assert.deepEqual(await move("a/x2", toDir), { error: "Unsupported" }, toDir);
    }
    assert.ok(has("a/x2/y"));
  });

  it("LF49 LF65 refuses '', '.' and 'a/..' at either end, sent straight to the session layer", async () => {
    for (const rel of ["", ".", "a/..", "a/../a/x", "./a"]) assert.deepEqual(await move(rel, "b"), { error: "PermissionDenied" }, rel);
    for (const toDir of [".", "a/..", "b/", "./b"]) assert.deepEqual(await move("a/x", toDir), { error: "PermissionDenied" }, toDir);
    assert.ok(has("a/x"));
  });

  it("LF65 answers a name already in the folder AlreadyExists and leaves the source unchanged", async () => {
    write("b/x", "kept");
    const before = fs.lstatSync(at("a/x"));
    assert.deepEqual(await move("a/x", "b"), { error: "AlreadyExists" });
    assert.equal(fs.readFileSync(at("b/x"), "utf8"), "kept");
    assert.equal(fs.lstatSync(at("a/x")).ino, before.ino);
    assert.equal(fs.readFileSync(at("a/x"), "utf8"), "a/x");
  });

  it("LF65 answers a missing source NotFound and a file as toDir NotADirectory", async () => {
    assert.deepEqual(await move("a/none", "b"), { error: "NotFound" });
    write("file");
    assert.deepEqual(await move("a/x", "file"), { error: "NotADirectory" });
    assert.deepEqual(await move("a/x", "none"), { error: "NotFound" });
  });

  it("LF55 asks main's own box once for both ends, and a no leaves the disk as it was", async () => {
    write("hooks/pre-commit");
    write("ci.yml");
    fs.mkdirSync(at(".husky"));
    fs.mkdirSync(at(".github/workflows"), { recursive: true });
    answer = () => false;
    assert.deepEqual(await move("hooks/pre-commit", ".husky"), { error: "PermissionDenied" });
    assert.deepEqual(await move("ci.yml", ".github/workflows"), { error: "PermissionDenied" });
    assert.ok(has("hooks/pre-commit") && has("ci.yml") && !has(".husky/pre-commit"));
    assert.deepEqual(asked, [
      { label: "~/aa", name: "hooks/pre-commit", into: ".husky" },
      { label: "~/aa", name: "ci.yml", into: ".github/workflows" },
    ]);
    reopen();
    answer = () => true;
    assert.deepEqual(await move("hooks/pre-commit", ".husky"), { ok: true, rel: ".husky/pre-commit" });
    reopen();
    assert.deepEqual(await move(".husky", "hooks"), { ok: true, rel: "hooks/.husky" });
    assert.deepEqual(asked.at(-1), { label: "~/aa", name: ".husky", folder: true, into: "hooks" });
  });

  it("LF51 LF65 refuses anything into or out of a .git, by name or where a link leads", async () => {
    write(".git/hooks/h");
    fs.symlinkSync(at(".git"), at("hidden"));
    for (const toDir of [".git", ".git/hooks", "hidden", "hidden/hooks"]) {
      assert.deepEqual(await move("a/x", toDir), { error: "PermissionDenied" }, toDir);
    }
    for (const rel of [".git/hooks/h", "hidden/hooks", ".git"]) assert.deepEqual(await move(rel, "b"), { error: "PermissionDenied" }, rel);
    fs.mkdirSync(at("a/.GIT"));
    assert.deepEqual(await move("a/.GIT", "b"), { error: "PermissionDenied" });
    assert.ok(has("a/x") && has(".git/hooks/h"));
  });

  it("LF49 stays read-only on Windows and in a folder whose owner did not allow edits", async () => {
    reopen({ platform: "win32" });
    assert.deepEqual(await move("a/x", "b"), { error: "ReadOnly" });
    reopen();
    roots.edits.delete(ID_A);
    assert.deepEqual(await move("a/x", "b"), { error: "ReadOnly" });
    assert.ok(has("a/x"));
  });

  it("LF49 reads allowEdits fresh at commit: a flip after the box answer gives ReadOnly", async () => {
    fs.mkdirSync(at(".husky"));
    answer = () => { roots.edits.delete(ID_A); return true; };
    assert.deepEqual(await move("a/x", ".husky"), { error: "ReadOnly" });
    assert.ok(has("a/x"));
  });

  it("LF66 refuses a folder past 10 000 entries and does not move it", async () => {
    fs.mkdirSync(at("big"));
    for (let index = 0; index < 10_001; index += 1) fs.writeFileSync(at(`big/${index}`), "");
    assert.deepEqual(await move("big", "b"), { error: "TooLarge", why: "too-large" });
    assert.ok(has("big/10000") && !has("b/big"));
  });

  it("LF66 refuses a folder holding a .git, however deep", async () => {
    write("repo/src/.git/HEAD");
    assert.deepEqual(await move("repo", "b"), { error: "PermissionDenied", why: "git" });
    assert.ok(has("repo/src/.git/HEAD"));
  });

  it("LF51 LF66 refuses a folder that is or holds another root, and a move onto a missing root's place", async () => {
    fs.mkdirSync(at("outer/inner"), { recursive: true });
    roots.map.set(ID_B, at("outer/inner"));
    assert.deepEqual(await move("outer", "b"), { error: "PermissionDenied" });
    assert.deepEqual(await move("outer/inner", "b"), { error: "PermissionDenied" });
    roots.map.set(ID_B, at("b/x"));
    assert.deepEqual(await move("a/x", "b"), { error: "PermissionDenied" });
    roots.map.delete(ID_B);
    roots.claimed.push(at("outer"));
    assert.deepEqual(await move("outer", "b"), { error: "PermissionDenied" });
    assert.ok(has("outer/inner") && has("a/x"));
  });

  it("LF54 in a workspace root refuses a .omd at either end, a folder holding one, or with a sibling <name>.omd", async () => {
    reopen({ workspaces: asWorkspace });
    write("p.OMD");
    write("docs/n.omd");
    write("pics/cat.png");
    write("pics.omd");
    fs.mkdirSync(at("lone"));
    assert.deepEqual(await move("p.OMD", "b"), { error: "ReadOnly", why: "page" });
    assert.deepEqual(await move("docs", "b"), { error: "ReadOnly", why: "page" });
    assert.deepEqual(await move("pics", "b"), { error: "ReadOnly", why: "page" });
    write("b/lone.Omd");
    assert.deepEqual(await move("lone", "b"), { error: "ReadOnly", why: "page" });
    assert.deepEqual(await move("a/x", "b"), { ok: true, rel: "b/x" });
    reopen();
    assert.deepEqual(await move("docs", "b"), { ok: true, rel: "b/docs" });
  });

  it("LF50 runs a move and a new folder one at a time per root", async () => {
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
    const answers = await Promise.all([move("a/x", "b"), sessions.call(id, "1:1", { op: "mkdir", root: ID_A, rel: "c" }), move("d", "b")]);
    assert.deepEqual(answers, [{ ok: true, rel: "b/x" }, { ok: true }, { ok: true, rel: "b/d" }]);
    assert.equal(most, 1);
  });

  it("LF67 answers a rename that fails EXDEV with a refusal, never a copy, and leaves the source", async () => {
    const used = [];
    const spy = (name) => async () => { used.push(name); };
    const exdev = async () => { throw Object.assign(new Error("EXDEV: cross-device link not permitted"), { code: "EXDEV" }); };
    const before = fs.lstatSync(at("a/x"));
    reopen({ ops: { ...fsOps, rename: exdev, save: spy("save"), write: spy("write"), remove: spy("remove"), mkdir: spy("mkdir"), copy: spy("copy") } });
    assert.deepEqual(await move("a/x", "b"), { error: "Unsupported" });
    assert.deepEqual(used, []);
    const now = fs.lstatSync(at("a/x"));
    assert.deepEqual([now.ino, now.size, now.mtimeMs], [before.ino, before.size, before.mtimeMs]);
    assert.ok(!has("b/x"));
    reopen({ ops: { ...fsOps, rename: async () => { throw Object.assign(new Error("EACCES"), { code: "EACCES" }); } } });
    assert.deepEqual(await move("a/x", "b"), { error: "PermissionDenied" });
  });
});
