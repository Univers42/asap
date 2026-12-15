// How main runs git (ruling WB25-WB28, WB31, WB32): hardening travels in the env, the env is built
// from nothing, only a real `.git` directory owned by this user is served, and each run is bounded
// in time and output and killed as a whole process group.
const { describe, it, before, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const { execFileSync } = require("node:child_process");

const load = () => import(pathToFileURL(path.join(__dirname, "..", "native", "gitRunner.mjs")).href);
const { HOST_GIT: GIT, configPath } = require("./support/host-git.js");

// The sh fakes and process-group kills are POSIX: Windows spawns no shebang and has no groups (gitRunner Caveat).
const POSIX = { skip: process.platform === "win32" ? "a sh fake git and process groups are POSIX-only (gitRunner Caveat, WB32)" : false };
const realGit = { resolve: async () => ({ path: GIT, version: [2, 43, 0] }) };
let scratch;

function git(cwd, ...args) {
  return execFileSync(GIT, ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd, encoding: "utf8" });
}

function makeRepo(name) {
  const root = path.join(scratch, name);
  fs.mkdirSync(root, { recursive: true });
  git(root, "init", "-q", "-b", "main");
  fs.writeFileSync(path.join(root, "a.txt"), "one\n");
  git(root, "add", "a.txt");
  git(root, "commit", "-q", "-m", "first");
  return root;
}

function fakeGit(name, body) {
  const file = path.join(scratch, name);
  fs.writeFileSync(file, `#!/bin/sh\n${body}\n`, { mode: 0o755 });
  return { resolve: async () => ({ path: file, version: [2, 43, 0] }) };
}

async function runner(overrides = {}) {
  const { createGitRunner } = await load();
  const home = path.join(scratch, "home");
  fs.mkdirSync(home, { recursive: true });
  const globalFile = path.join(scratch, "empty-global");
  fs.writeFileSync(globalFile, "");
  return createGitRunner({
    binary: realGit, hooksDir: path.join(scratch, "no-hooks"), noProgram: path.join(scratch, "no-such-program"),
    globalFile, home, platform: process.platform, ...overrides,
  });
}

const whyOf = (why) => (error) => error.why === why;

// A killed child stays a zombie until init reaps it, so `kill(pid, 0)` is polled, not asked once.
async function gone(pid) {
  for (let tries = 0; tries < 40; tries += 1) {
    try { process.kill(pid, 0); } catch { return true; }
    await new Promise((done) => setTimeout(done, 50));
  }
  return false;
}

describe("git runner (WB25-WB28, WB31, WB32)", () => {
  before(() => { scratch = fs.mkdtempSync(path.join(os.tmpdir(), "git-runner-")); });
  after(() => fs.rmSync(scratch, { recursive: true, force: true }));

  it("builds the env from nothing and carries the hardening as GIT_CONFIG pairs (WB25, WB27)", async () => {
    const { gitEnv, hardeningPairs } = await load();
    const pairs = hardeningPairs({ hooksDir: "/h", noProgram: "/n" });
    const env = gitEnv({ platform: "linux", home: "/home/u", env: { EVIL: "1", GIT_DIR: "/x" }, globalFile: "/g", root: "/r", pairs });
    assert.equal(env.EVIL, undefined);
    assert.equal(env.PATH, "/usr/bin:/bin");
    assert.equal(env.GIT_DIR, path.join("/r", ".git"));
    assert.equal(env.GIT_WORK_TREE, "/r");
    assert.equal(env.GIT_CONFIG_NOSYSTEM, "1");
    assert.equal(env.GIT_CONFIG_GLOBAL, "/g");
    assert.equal(env.GIT_TERMINAL_PROMPT, "0");
    assert.equal(env.LC_ALL, "C");
    assert.equal(Number(env.GIT_CONFIG_COUNT), pairs.length);
    const keys = pairs.map(([key]) => key);
    for (const key of ["core.fsmonitor", "core.hooksPath", "core.sshCommand", "diff.external", "credential.helper",
      "protocol.allow", "gpg.program", "gpg.ssh.program", "gpg.x509.program", "submodule.recurse"]) {
      assert.ok(keys.includes(key), key);
    }
    const win = gitEnv({ platform: "win32", home: "C:\\u", env: { SystemRoot: "D:\\W" }, globalFile: "g", root: "C:\\r", pairs: [] });
    assert.equal(win.PATH, "D:\\W\\System32");
    assert.equal(win.SystemRoot, "D:\\W");
  });

  it("blanks every declared driver, names with `=` and spaces included, and refuses a control byte (WB26)", async () => {
    const { driverPairs } = await load();
    const pairs = driverPairs("filter.a=b.clean\ntouch x\0diff.sp ace.textconv\ncat\0filter.two\0diff.x.y.command\nz\0");
    const map = new Map(pairs);
    assert.equal(map.get("filter.a=b.clean"), "");
    assert.equal(map.get("filter.a=b.process"), "");
    assert.equal(map.get("filter.a=b.required"), "false");
    assert.equal(map.get("diff.sp ace.textconv"), "");
    assert.equal(map.get("diff.x.y.command"), "");
    assert.ok(![...map.keys()].some((key) => key.startsWith("filter.two")));
    assert.throws(() => driverPairs("filter.a\u0001b.clean\nx\0"), whyOf("git-failed"));
  });

  it("runs status in a real repo and never runs a filter named `a=b`", async () => {
    const root = makeRepo("plain");
    const marker = path.join(scratch, "ran-a-filter");
    fs.appendFileSync(path.join(root, ".git", "config"), `[filter "a=b"]\n\tclean = touch ${configPath(marker)}\n\trequired = true\n`);
    fs.writeFileSync(path.join(root, ".gitattributes"), "*.txt filter=a=b\n");
    fs.writeFileSync(path.join(root, "a.txt"), "two\n");
    const run = (await runner()).run;
    const answer = await run(root, ["status", "--porcelain=v2", "-z"]);
    assert.equal(answer.code, 0);
    assert.match(answer.stdout.toString("utf8"), /a\.txt/);
    await run(root, ["add", "--", "a.txt"]);
    assert.equal(fs.existsSync(marker), false);
  });

  it("serves the root it was given even when core.worktree points elsewhere", async () => {
    const root = makeRepo("worktree-key");
    const elsewhere = path.join(scratch, "elsewhere");
    fs.mkdirSync(elsewhere);
    fs.writeFileSync(path.join(elsewhere, "outside.txt"), "x\n");
    git(root, "config", "core.worktree", elsewhere);
    fs.writeFileSync(path.join(root, "inside.txt"), "y\n");
    const answer = await (await runner()).run(root, ["status", "--porcelain=v2", "-z", "--untracked-files=all"]);
    const text = answer.stdout.toString("utf8");
    assert.match(text, /inside\.txt/);
    assert.doesNotMatch(text, /outside\.txt/);
  });

  it("refuses a gitfile and a symlinked .git (WB31)", async () => {
    const root = makeRepo("main-tree");
    const linked = path.join(scratch, "linked-tree");
    git(root, "worktree", "add", "-q", linked);
    const symlinked = path.join(scratch, "symlinked");
    fs.mkdirSync(symlinked);
    fs.symlinkSync(path.join(root, ".git"), path.join(symlinked, ".git"), "junction");
    const run = (await runner()).run;
    await assert.rejects(run(linked, ["status"]), whyOf("not-a-repo"));
    await assert.rejects(run(symlinked, ["status"]), whyOf("not-a-repo"));
    await assert.rejects(run(path.join(scratch, "no-repo-here"), ["status"]), whyOf("not-a-repo"));
  });

  it("refuses a .git another user owns (WB28)", { skip: process.platform === "win32" ? "Windows has no POSIX owner uid (gitRunner checks it where getuid exists)" : false }, async () => {
    const root = makeRepo("owned-tree");
    const foreign = (await runner({ getuid: () => process.getuid() + 1 })).run;
    await assert.rejects(foreign(root, ["status"]), whyOf("not-a-repo"));
  });

  it("kills the whole process group at the deadline (WB32)", POSIX, async () => {
    const root = makeRepo("sleeper");
    const pidFile = path.join(scratch, "sleeper.pid");
    const binary = fakeGit("sleeper.sh", `sleep 30 &\necho $! > '${pidFile}'\nwait`);
    const run = (await runner({ binary, timeoutMs: 400 })).run;
    await assert.rejects(run(root, ["status"]), whyOf("timeout"));
    const pid = Number(fs.readFileSync(pidFile, "utf8"));
    assert.equal(await gone(pid), true, "the forked sleeper outlived the deadline");
  });

  it("kills every live process group on stop, as main does when the app quits", POSIX, async () => {
    const root = makeRepo("quitter");
    const pidFile = path.join(scratch, "quitter.pid");
    const binary = fakeGit("quitter.sh", `sleep 30 &\necho $! > '${pidFile}'\nwait`);
    const live = await runner({ binary, timeoutMs: 20_000 });
    const pending = live.run(root, ["status"]);
    for (let tries = 0; tries < 40 && !fs.existsSync(pidFile); tries += 1) await new Promise((done) => setTimeout(done, 25));
    const pid = Number(fs.readFileSync(pidFile, "utf8"));
    live.stop();
    await assert.rejects(pending, whyOf("timeout"));
    assert.equal(await gone(pid), true, "the forked sleeper outlived stop()");
  });

  it("refuses output over the cap (WB32)", async () => {
    const root = makeRepo("loud");
    fs.writeFileSync(path.join(root, "big.txt"), "x".repeat(8192));
    git(root, "add", "big.txt");
    git(root, "commit", "-q", "-m", "big");
    const run = (await runner({ capBytes: 4096 })).run;
    await assert.rejects(run(root, ["show", "HEAD:big.txt"]), whyOf("git-failed"));
  });

  it("keeps git's stderr in main's log", async () => {
    const root = makeRepo("stderr");
    const lines = [];
    const run = (await runner({ log: (line) => lines.push(line) })).run;
    const answer = await run(root, ["diff", "--no-such-flag"]);
    assert.notEqual(answer.code, 0);
    assert.ok(lines.some((line) => /no-such-flag/.test(line)));
  });

  it("answers busy past eight runs queued on one root", POSIX, async () => {
    const root = makeRepo("queue");
    const binary = fakeGit("slow.sh", "sleep 0.05");
    const run = (await runner({ binary })).run;
    const results = await Promise.allSettled(Array.from({ length: 12 }, () => run(root, ["status"])));
    assert.ok(results.some((result) => result.status === "rejected" && result.reason.why === "busy"));
    assert.ok(results.some((result) => result.status === "fulfilled"));
    assert.equal((await run(root, ["status"])).code, 0);
  });

  it("reads the owner's identity from their own config, empty when unset (WB28)", async () => {
    const root = makeRepo("owner");
    const home = path.join(scratch, "owner-home");
    fs.mkdirSync(home);
    fs.writeFileSync(path.join(home, ".gitconfig"), "[user]\n\tname = Owner Name\n\temail = owner@example.test\n");
    const { createGitRunner } = await load();
    const options = { binary: realGit, hooksDir: "/x", noProgram: "/x", globalFile: "/dev/null", platform: process.platform };
    assert.deepEqual(await createGitRunner({ ...options, home }).ownerValues(root),
      { name: "Owner Name", email: "owner@example.test", excludesFile: "" });
    const bare = path.join(scratch, "bare-home");
    fs.mkdirSync(bare);
    assert.deepEqual(await createGitRunner({ ...options, home: bare }).ownerValues(root), { name: "", email: "", excludesFile: "" });
  });
});
