// The Source Control writes of a local root (ADR 0109 U3, ruling WB33, WB34, WB36): stage and unstage
// need the folder allowed for edits; a commit also needs the owner's yes in main's own box, runs no
// hook, takes the owner's identity, and refuses a bad message before any git runs.
const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { gitWorld, git } = require("./support/git-world.js");

const skip = process.platform === "win32" && "Windows is off this round (LF23)";
const ON = { write: true, edits: true };
const indexOf = (dir) => git(dir, "status", "--porcelain=v1").trimEnd();

describe("Source Control writes (ADR 0109 U3)", { skip }, () => {
  it("answers git-off for a write while the write side is off, even when reads are on", async (t) => {
    const world = await gitWorld(t, { edits: true });
    assert.equal((await world.op({ op: "gitStatus" })).canWrite, false);
    assert.deepEqual(await world.op({ op: "gitStage", rels: ["a.txt"] }), { error: "Unsupported", why: "git-off" });
    assert.deepEqual(await world.op({ op: "gitCommit", message: "m" }), { error: "Unsupported", why: "git-off" });
  });

  it("refuses a write to a folder not allowed for edits (LF34)", async (t) => {
    const world = await gitWorld(t, { write: true, edits: false });
    fs.writeFileSync(path.join(world.dir, "a.txt"), "two\n");
    assert.equal((await world.op({ op: "gitStage", rels: ["a.txt"] })).error, "ReadOnly");
    assert.equal(indexOf(world.dir), " M a.txt");
  });

  it("answers read-only for every write on Windows", async (t) => {
    const world = await gitWorld(t, { ...ON, platform: "win32" });
    assert.equal((await world.op({ op: "gitStatus" })).canWrite, false);
    for (const body of [{ op: "gitStage", rels: ["a.txt"] }, { op: "gitUnstage", rels: ["a.txt"] }, { op: "gitCommit", message: "m" }]) {
      assert.deepEqual(await world.op(body), { error: "ReadOnly", why: "read-only" }, body.op);
    }
  });

  it("stages and unstages a change, a literal name never globbing", async (t) => {
    const world = await gitWorld(t, ON);
    assert.equal((await world.op({ op: "gitStatus" })).canWrite, true);
    fs.writeFileSync(path.join(world.dir, "a.txt"), "two\n");
    fs.writeFileSync(path.join(world.dir, "b.txt"), "b\n");
    fs.writeFileSync(path.join(world.dir, "*.txt"), "star\n");
    assert.deepEqual(await world.op({ op: "gitStage", rels: ["a.txt", "*.txt"] }), { ok: true });
    assert.equal(indexOf(world.dir), ['A  *.txt', "M  a.txt", "?? b.txt"].join("\n"));
    assert.deepEqual(await world.op({ op: "gitUnstage", rels: ["a.txt"] }), { ok: true });
    assert.equal(indexOf(world.dir), ['A  *.txt', " M a.txt", "?? b.txt"].join("\n"));
  });

  it("unstages in a repository with no commit yet", async (t) => {
    const world = await gitWorld(t, { ...ON, empty: true });
    fs.writeFileSync(path.join(world.dir, "x.txt"), "x\n");
    assert.deepEqual(await world.op({ op: "gitStage", rels: ["x.txt"] }), { ok: true });
    assert.equal(indexOf(world.dir), "A  x.txt");
    assert.deepEqual(await world.op({ op: "gitUnstage", rels: ["x.txt"] }), { ok: true });
    assert.equal(indexOf(world.dir), "?? x.txt");
  });

  it("commits with the owner's identity after the yes, running no hook (WB34)", async (t) => {
    const world = await gitWorld(t, ON);
    const marker = path.join(world.scratch, "hook-ran");
    for (const hook of ["pre-commit", "commit-msg", "post-commit", "prepare-commit-msg"]) {
      fs.writeFileSync(path.join(world.dir, ".git", "hooks", hook), `#!/bin/sh\ntouch '${marker}'\n`, { mode: 0o755 });
    }
    fs.writeFileSync(path.join(world.dir, "a.txt"), "two\n");
    await world.op({ op: "gitStage", rels: ["a.txt"] });
    assert.deepEqual(await world.op({ op: "gitCommit", message: "second line one\n\nbody --amend" }), { ok: true, committed: true });
    assert.deepEqual(world.boxes, [{ firstLine: "second line one", author: "Owner <owner@example.test>" }]);
    assert.equal(git(world.dir, "log", "-1", "--format=%an <%ae>|%s|%b").trim(), "Owner <owner@example.test>|second line one|body --amend");
    assert.equal(fs.existsSync(marker), false);
    assert.equal(git(world.dir, "rev-list", "--count", "HEAD").trim(), "2");
  });

  it("commits nothing when the owner cancels", async (t) => {
    const world = await gitWorld(t, { ...ON, commitAnswer: false });
    fs.writeFileSync(path.join(world.dir, "a.txt"), "two\n");
    await world.op({ op: "gitStage", rels: ["a.txt"] });
    assert.deepEqual(await world.op({ op: "gitCommit", message: "m" }), { ok: true, committed: false });
    assert.equal(git(world.dir, "rev-list", "--count", "HEAD").trim(), "1");
  });

  it("answers busy when main cannot open its box (LF29)", async (t) => {
    const world = await gitWorld(t, { ...ON, focused: false });
    fs.writeFileSync(path.join(world.dir, "a.txt"), "two\n");
    await world.op({ op: "gitStage", rels: ["a.txt"] });
    assert.equal((await world.op({ op: "gitCommit", message: "m" })).error, "Interrupted");
    assert.deepEqual(world.boxes, []);
    assert.equal(git(world.dir, "rev-list", "--count", "HEAD").trim(), "1");
  });

  it("refuses an empty, oversized or NUL-carrying message before any git runs", async (t) => {
    const world = await gitWorld(t, ON);
    const cases = [["", "git-failed"], [" \n", "git-failed"], ["x".repeat(8193), "too-large"], ["a\0b", "unsafe-name"]];
    for (const [message, why] of cases) {
      assert.equal((await world.op({ op: "gitCommit", message })).why, why, why);
    }
    assert.deepEqual(world.spawned, []);
    assert.deepEqual(world.boxes, []);
  });

  it("refuses a commit when the owner has no git identity, asking nothing", async (t) => {
    const world = await gitWorld(t, { ...ON, identity: false });
    assert.deepEqual(await world.op({ op: "gitCommit", message: "m" }), { error: "PermissionDenied", why: "git-identity" });
    assert.deepEqual(world.boxes, []);
  });
});
