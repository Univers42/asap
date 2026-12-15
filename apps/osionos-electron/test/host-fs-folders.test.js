"use strict";
// New folder in a "This computer" root (ruling 2026-12-13 disk file tabs, amendment D): only once
// the owner allowed edits, read fresh at commit (LF49); never the root itself nor a `.git` (LF49,
// LF51); create-only and non-recursive, asking before a folder that tools run (LF52). Deletes stay
// refused until their own ship gates (LF38(d), U4, U7, U8); renames are host-fs-renames.test.js.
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
const made = [];
after(() => { for (const dir of made) fs.rmSync(dir, { recursive: true, force: true }); });

describe("New folder in a This computer root (LF49-LF52)", { skip: process.platform === "win32" && "Windows is off this round (LF23)" }, () => {
  let createFsSessions, dir, roots, asked, answer, sessions, id;
  const open = (extra = {}) => createFsSessions({
    roots, chooseFolder: async () => null, isFocused: () => true, isLive: () => true,
    confirmSensitive: async (box) => { asked.push(box); return answer(box); },
    ...extra,
  });
  const mkdir = (rel) => sessions.call(id, "1:1", { op: "mkdir", root: ID_A, rel });
  const isDir = (rel) => fs.statSync(path.join(dir, rel), { throwIfNoEntry: false })?.isDirectory() === true;

  beforeEach(async () => {
    ({ createFsSessions } = await import(pathToFileURL(modulePath).href));
    dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "host-fs-folders-")));
    made.push(dir);
    fs.mkdirSync(path.join(dir, "src"));
    roots = fakeRoots({ [ID_A]: dir });
    roots.edits.add(ID_A);
    asked = [];
    answer = () => true;
    sessions = open();
    id = sessions.hello("1:1");
  });

  it("creates a folder once the owner allowed edits", async () => {
    assert.deepEqual(await mkdir("src/notes"), { ok: true });
    assert.ok(isDir("src/notes"));
    assert.deepEqual(asked, []);
  });

  it("stays read-only in a folder whose owner did not allow edits", async () => {
    roots.edits.delete(ID_A);
    assert.deepEqual(await mkdir("notes"), { error: "ReadOnly" });
    assert.ok(!isDir("notes"));
  });

  it("LF49 stays read-only on Windows, edits allowed or not", async () => {
    sessions = open({ platform: "win32" });
    id = sessions.hello("1:1");
    assert.deepEqual(await mkdir("notes"), { error: "ReadOnly" });
    assert.ok(!isDir("notes"));
  });

  it("LF49 never makes the root itself: '', '.' and 'a/..' sent straight to the session layer", async () => {
    for (const rel of ["", ".", "src/..", "missing/..", "./", "src/../.."]) {
      assert.deepEqual(await mkdir(rel), { error: "PermissionDenied" }, rel);
    }
  });

  it("LF49 reads allowEdits fresh at commit: a flip after the box answer gives ReadOnly", async () => {
    answer = () => { roots.edits.delete(ID_A); return true; };
    assert.deepEqual(await mkdir(".husky"), { error: "ReadOnly" });
    assert.ok(!isDir(".husky"));
  });

  it("LF51 refuses a .git at the path asked for or where a link leads", async () => {
    fs.mkdirSync(path.join(dir, ".git"));
    fs.symlinkSync(path.join(dir, ".git"), path.join(dir, "hidden"));
    for (const rel of [".git", ".git/hooks", "src/.GIT", "hidden/hooks"]) {
      assert.deepEqual(await mkdir(rel), { error: "PermissionDenied" }, rel);
    }
    assert.deepEqual(fs.readdirSync(path.join(dir, ".git")), []);
  });

  it("LF52 answers an existing name with AlreadyExists and a missing parent with NotFound", async () => {
    assert.deepEqual(await mkdir("src"), { error: "AlreadyExists" });
    assert.deepEqual(await mkdir("missing/notes"), { error: "NotFound" });
    assert.ok(!isDir("missing"));
  });

  it("LF52 asks main's own box before .husky, .vscode and .github/workflows, and a no makes nothing", async () => {
    fs.mkdirSync(path.join(dir, ".github"));
    answer = () => false;
    for (const rel of [".husky", ".vscode", ".github/workflows"]) {
      assert.deepEqual(await mkdir(rel), { error: "PermissionDenied" }, rel);
      assert.ok(!isDir(rel), rel);
    }
    assert.deepEqual(asked, [".husky", ".vscode", ".github/workflows"].map((name) => ({ label: "~/aa", name, folder: true })));
    // A fresh window: LF11 caps main's boxes at three per 10 s across every frame.
    sessions = open();
    id = sessions.hello("1:1");
    answer = () => true;
    assert.deepEqual(await mkdir(".husky"), { ok: true });
    assert.ok(isDir(".husky"));
  });

  it("LF50 runs one structural op at a time per root, and a second create of one name is AlreadyExists", async () => {
    const fsOps = await import(pathToFileURL(opsPath).href);
    let running = 0;
    let most = 0;
    const mkdirOne = async (root, rel) => {
      running += 1;
      most = Math.max(most, running);
      await new Promise((done) => setTimeout(done, 5));
      try { await fsOps.mkdir(root, rel); } finally { running -= 1; }
    };
    sessions = open({ ops: { ...fsOps, mkdir: mkdirOne } });
    id = sessions.hello("1:1");
    const [one, two, other] = await Promise.all([mkdir("notes"), mkdir("notes"), mkdir("src/a")]);
    // Which "notes" wins is the queue's order, not the send order: each call's checks are async
    // before it queues (6 of 64 loaded runs had the second one first).
    assert.deepEqual([one, two].sort((a, b) => Number(Boolean(b.ok)) - Number(Boolean(a.ok))), [{ ok: true }, { error: "AlreadyExists" }]);
    assert.deepEqual(other, { ok: true });
    assert.equal(most, 1);
  });

  it("never deletes without a Trash, whatever the folder allows (LF56)", async () => {
    assert.deepEqual(await sessions.call(id, "1:1", { op: "delete", root: ID_A, rel: "src", recursive: true }), { error: "Io", why: "no-trash" });
    assert.ok(isDir("src"));
  });
});
