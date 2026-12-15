// The Source Control reads of a local root (ADR 0109 U3, ruling WB28, WB33, WB35, WB36): explicit API
// rows that name entries by rel, status / diff / log answered without one absolute path, a side that
// is off answering git-off, and no argv that names a remote.
const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const { gitWorld, git, post, ID_A } = require("./support/git-world.js");

const skip = process.platform === "win32" && "Windows is off this round (LF23)";
const READS = [{ op: "gitStatus" }, { op: "gitLog" }, { op: "gitDiff", rel: "a.txt", staged: false }];

describe("Source Control reads (ADR 0109 U3)", { skip }, () => {
  it("refuses GET, a wrong Origin, a non-JSON body and a bad shape, running no git", async (t) => {
    const world = await gitWorld(t);
    const { session } = world;
    for (const body of [...READS, { op: "gitStage", rels: ["a.txt"] }, { op: "gitCommit", message: "m" }].map((one) => ({ ...one, session, root: ID_A }))) {
      assert.equal((await world.handle(post(body, { method: "GET" }))).status, 405);
      assert.equal((await world.handle(post(body, { headers: { origin: "app://osionos" } }))).status, 403);
      assert.equal((await world.handle(post(body, { initiator: "app://osionos" }))).status, 403);
      assert.equal((await world.handle(post(JSON.stringify(body), { headers: { "content-type": "text/plain" } }))).status, 415);
      assert.equal((await world.ask({ ...body, path: "/etc" })).status, 400, body.op);
    }
    for (const bad of [
      { op: "gitDiff", rel: "../x", staged: false }, { op: "gitDiff", rel: ".git/config", staged: false },
      { op: "gitDiff", rel: "", staged: false }, { op: "gitDiff", rel: "a.txt" }, { op: "gitDiff", rel: "a.txt", staged: "no" },
      { op: "gitStage", rels: [] }, { op: "gitStage", rels: "a.txt" }, { op: "gitStage", rels: ["sub/.GIT/hooks/x"] },
      { op: "gitStage", rels: Array.from({ length: 257 }, (_, index) => `f${index}`) }, { op: "gitCommit", message: 7 },
    ]) {
      assert.equal((await world.ask({ ...bad, session, root: ID_A })).status, 400, JSON.stringify(bad).slice(0, 80));
    }
    assert.deepEqual(world.spawned, []);
  });

  it("refuses an unknown root", async (t) => {
    const world = await gitWorld(t);
    for (const body of READS) assert.deepEqual(await world.op({ ...body, root: "b".repeat(16) }), { error: "PermissionDenied" });
  });

  it("answers status, both diffs and the log, with no absolute path in any answer", async (t) => {
    const world = await gitWorld(t);
    fs.writeFileSync(path.join(world.dir, "a.txt"), "two\n");
    fs.writeFileSync(path.join(world.dir, "staged.txt"), "s\n");
    git(world.dir, "add", "staged.txt");
    fs.writeFileSync(path.join(world.dir, "new file.txt"), "n\n");
    const status = await world.op({ op: "gitStatus" });
    assert.equal(status.branch, "main");
    assert.equal(status.canWrite, false);
    const byRel = Object.fromEntries(status.files.map((file) => [file.rel, `${file.x}${file.y}`]));
    assert.deepEqual(byRel, { "a.txt": ".M", "staged.txt": "A.", "new file.txt": "??" });
    const unstaged = await world.op({ op: "gitDiff", rel: "a.txt", staged: false });
    assert.match(unstaged.text, /^-one$/m);
    assert.match(unstaged.text, /^\+two$/m);
    assert.match((await world.op({ op: "gitDiff", rel: "staged.txt", staged: true })).text, /^\+s$/m);
    const log = await world.op({ op: "gitLog" });
    assert.equal(log.commits.length, 1);
    assert.equal(log.commits[0].subject, "first");
    for (const answer of [status, unstaged, log]) assert.ok(!JSON.stringify(answer).includes(world.scratch));
    // The frame's desktopFsClient resolves only an answer that says ok: true; without it every read was a refusal.
    for (const answer of [status, unstaged, log]) assert.equal(answer.ok, true, JSON.stringify(answer).slice(0, 80));
  });

  it("reads a rel as a literal name, never a glob", async (t) => {
    const world = await gitWorld(t);
    fs.writeFileSync(path.join(world.dir, "a.txt"), "two\n");
    assert.deepEqual(await world.op({ op: "gitDiff", rel: "*.txt", staged: false }), { ok: true, text: "" });
    assert.deepEqual(await world.op({ op: "gitDiff", rel: ":(glob)*", staged: false }), { ok: true, text: "" });
  });

  it("answers an empty log and an initial status for a repository with no commit", async (t) => {
    const world = await gitWorld(t, { empty: true });
    fs.writeFileSync(path.join(world.dir, "x.txt"), "x\n");
    assert.deepEqual(await world.op({ op: "gitLog" }), { ok: true, commits: [] });
    const status = await world.op({ op: "gitStatus" });
    assert.equal(status.initial, true);
    assert.deepEqual(status.files.map((file) => file.rel), ["x.txt"]);
  });

  it("answers not-a-repo for a folder whose .git is not its own directory", async (t) => {
    const world = await gitWorld(t);
    fs.rmSync(path.join(world.dir, ".git"), { recursive: true });
    fs.writeFileSync(path.join(world.dir, ".git"), "gitdir: /elsewhere\n");
    assert.deepEqual(await world.op({ op: "gitStatus" }), { error: "Unsupported", why: "not-a-repo" });
  });

  it("answers git-off for every op while the side is off, running no git (WB36)", async (t) => {
    const world = await gitWorld(t, { read: false, write: true, edits: true });
    for (const body of [...READS, { op: "gitStage", rels: ["a.txt"] }, { op: "gitCommit", message: "m" }]) {
      assert.deepEqual(await world.op(body), { error: "Unsupported", why: "git-off" }, body.op);
    }
    assert.deepEqual(world.spawned, []);
  });

  it("runs no argv that names a remote or the network (WB35)", async () => {
    const { ARGV } = await import(pathToFileURL(path.join(__dirname, "..", "native", "hostFsGit.mjs")).href);
    const network = /^(push|fetch|pull|clone|remote|ls-remote|submodule|archive|send-email|request-pull|daemon|http-.*|bundle)$/;
    for (const [name, argv] of Object.entries(ARGV)) {
      assert.ok(!network.test(argv[0]), `${name}: ${argv[0]}`);
      assert.ok(!argv.some((arg) => /^--(recurse-submodules|exec|upload-pack|receive-pack)/.test(arg)), name);
    }
    const source = fs.readFileSync(path.join(__dirname, "..", "native", "hostFsGit.mjs"), "utf8");
    for (const verb of ["push", "fetch", "pull", "clone", "ls-remote"]) assert.ok(!source.includes(`"${verb}"`), verb);
  });
});
