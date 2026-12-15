// Main's side of the Source Control panel (ADR 0109 U3): the WB36 flags, the commit box main draws
// (WB34), and the git main builds for a folder of this computer, with an empty global config and no
// hooks of its own (WB25, WB27).
const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const { execFileSync } = require("node:child_process");
const { wantsGit, commitBox, gitSide } = require("../desktop-git");

const NATIVE = path.join(__dirname, "..", "native");
const load = (file) => import(pathToFileURL(path.join(NATIVE, file)).href);

function scratchDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "desktop-git-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

describe("wantsGit — WB36 flags", () => {
  const none = "/no/such/desktop-config.json";
  it("reads on Linux only and writes nowhere by default", () => {
    assert.deepEqual(wantsGit({}, none, "linux"), { read: true, write: false });
    assert.deepEqual(wantsGit({}, none, "darwin"), { read: true, write: false });
    assert.deepEqual(wantsGit({}, none, "win32"), { read: false, write: false });
    assert.deepEqual(wantsGit({}, none, "win32"), { read: false, write: false });
  });
  it("takes the environment over the edition config, and the config over the default", (t) => {
    const file = path.join(scratchDir(t), "desktop-config.json");
    fs.writeFileSync(file, JSON.stringify({ gitRead: true, gitWrite: true }));
    assert.deepEqual(wantsGit({}, file, "darwin"), { read: true, write: true });
    assert.deepEqual(wantsGit({ ASAP_GIT_READ: "0", ASAP_GIT_WRITE: "0" }, file, "linux"), { read: false, write: false });
    assert.deepEqual(wantsGit({ ASAP_GIT_READ: "1", ASAP_GIT_WRITE: "1" }, none, "win32"), { read: true, write: true });
  });
  it("ignores a config value that is not a boolean", (t) => {
    const file = path.join(scratchDir(t), "desktop-config.json");
    fs.writeFileSync(file, JSON.stringify({ gitRead: "yes", gitWrite: 1 }));
    assert.deepEqual(wantsGit({}, file, "linux"), { read: true, write: false });
  });
});

describe("commitBox — WB34", () => {
  it("names the first line and the author, says hooks do not run, and Commit is the second button", () => {
    const box = commitBox({ firstLine: "fix the thing", author: "Owner <owner@example.test>" });
    assert.deepEqual(box.buttons, ["Cancel", "Commit"]);
    assert.match(box.message, /fix the thing/);
    assert.match(box.detail, /Owner <owner@example\.test>/);
    assert.match(box.detail, /hooks do not run/);
  });
  it("cuts a long first line", () => {
    const box = commitBox({ firstLine: "x".repeat(500), author: "A <a@b>" });
    assert.ok(box.message.length < 200);
  });
});

describe("gitSide — the git main runs", () => {
  it("serves status on a real repository and leaves an empty global config in its own folder", async (t) => {
    const dir = scratchDir(t);
    const repo = path.join(dir, "repo");
    fs.mkdirSync(repo);
    const git = (...args) => execFileSync("/usr/bin/git", ["-C", repo, ...args], { env: { PATH: "/usr/bin:/bin", HOME: dir, GIT_CONFIG_NOSYSTEM: "1" } });
    git("init", "-q", "-b", "main");
    fs.writeFileSync(path.join(repo, "a.txt"), "one\n");
    const side = await gitSide({ load, userDataDir: path.join(dir, "user-data"), home: dir, flags: { read: true, write: false }, confirmCommit: async () => false, platform: "linux" });
    t.after(() => side.stop());
    const ops = side.git({ rootOf: async () => repo, editable: async () => repo, inOneBox: (run) => run(), platform: "linux" });
    const status = await ops.call({ op: "gitStatus", root: "r" });
    assert.deepEqual(status.files.map((f) => [f.rel, f.x + f.y]), [["a.txt", "??"]]);
    assert.equal(status.canWrite, false);
    assert.equal(fs.readFileSync(path.join(dir, "user-data", "files-edition", "git", "empty-global"), "utf8"), "");
  });
  it("answers git-off for every op when reading is off", async (t) => {
    const dir = scratchDir(t);
    const side = await gitSide({ load, userDataDir: dir, home: dir, flags: { read: false, write: false }, confirmCommit: async () => false, platform: "linux" });
    const ops = side.git({ rootOf: async () => dir, editable: async () => dir, inOneBox: (run) => run(), platform: "linux" });
    const answer = await ops.call({ op: "gitStatus", root: "r" });
    assert.equal(answer.why, "git-off");
    side.stop();
  });
});
