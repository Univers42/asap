// WB30, the poison-repo canary ported from the ruling's probe: a repository and an owner HOME whose
// config names a program for every key git could run one through (fsmonitor, hooks, pager, editor,
// filters, textconv, external diff, gpg, credential, include.path, a submodule's own driver), then
// every Source Control op through the real API. Any program that runs leaves a mark; none may.
// A positive control runs plain git on the same repo and must leave marks, so the canary is armed.
const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { execFileSync } = require("node:child_process");
const { gitWorld } = require("./support/git-world.js");

const { HOST_GIT: GIT, configPath, plainGitEnv } = require("./support/host-git.js");

// Windows refuses git writes (hostFsGit), and ADR 0109 holds U3 write there until this canary is green
// on Windows too: the ops gate speaks as linux so every write still reaches the real runner and git.
const OPS_PLATFORM = process.platform === "win32" ? "linux" : process.platform;

function poison(world) {
  const marks = path.join(world.scratch, "marks");
  const canary = path.join(world.scratch, "canary.sh");
  fs.mkdirSync(marks);
  fs.writeFileSync(canary, `#!/bin/sh\necho "$0 $*" >> "${configPath(marks)}/$(basename "$0")"\ncat >/dev/null 2>&1 || true\nexit 0\n`, { mode: 0o755 });
  const mk = (name) => { const copy = path.join(world.scratch, name); fs.copyFileSync(canary, copy); fs.chmodSync(copy, 0o755); return configPath(copy); };
  const home = path.join(world.scratch, "home");
  const env = plainGitEnv(home);
  const git = (cwd, ...args) => execFileSync(GIT, ["-c", "user.name=a", "-c", "user.email=a@b", ...args], { cwd, env, encoding: "utf8" });
  const repo = world.dir;

  const sub = path.join(world.scratch, "subsrc");
  fs.mkdirSync(sub);
  git(sub, "init", "-q", "-b", "main");
  fs.writeFileSync(path.join(sub, "s.txt"), "x\n");
  git(sub, "add", "s.txt");
  git(sub, "commit", "-q", "-m", "s");
  git(repo, "-c", "protocol.file.allow=always", "submodule", "-q", "add", sub, "sub");
  fs.writeFileSync(path.join(repo, ".gitattributes"), "*.txt filter=evil diff=evil\n*.inc filter=incevil\n*.g filter=gevil\n");
  fs.writeFileSync(path.join(repo, "b.inc"), "inc\n");
  fs.writeFileSync(path.join(repo, "c.g"), "g\n");
  git(repo, "add", ".gitattributes", "b.inc", "c.g");
  git(repo, "commit", "-q", "-m", "attributes");
  const tree = git(repo, "rev-parse", "HEAD^{tree}").trim();
  const parent = git(repo, "rev-parse", "HEAD").trim();
  const signedBody = `tree ${tree}\nparent ${parent}\nauthor a <a@b> 1 +0000\ncommitter a <a@b> 1 +0000\ngpgsig -----BEGIN PGP SIGNATURE-----\n \n -----END PGP SIGNATURE-----\n\nsigned\n`;
  const signed = execFileSync(GIT, ["hash-object", "-t", "commit", "-w", "--stdin"], { cwd: repo, env, input: signedBody, encoding: "utf8" }).trim();
  git(repo, "update-ref", "refs/heads/main", signed);

  const hooks = path.join(world.scratch, "repo-hooks");
  fs.mkdirSync(hooks);
  for (const hook of ["pre-commit", "commit-msg", "post-commit", "post-index-change", "reference-transaction", "prepare-commit-msg", "pre-auto-gc"]) {
    fs.copyFileSync(canary, path.join(hooks, hook));
    fs.copyFileSync(canary, path.join(repo, ".git", "hooks", hook));
    fs.chmodSync(path.join(hooks, hook), 0o755);
    fs.chmodSync(path.join(repo, ".git", "hooks", hook), 0o755);
  }
  const subGit = git(path.join(repo, "sub"), "rev-parse", "--absolute-git-dir").trim();
  fs.appendFileSync(path.join(subGit, "config"), `[filter "subevil"]\n\tclean = ${mk("sub-filter-clean")}\n\tsmudge = ${mk("sub-filter-smudge")}\n[core]\n\tfsmonitor = ${mk("sub-fsmonitor")}\n`);
  fs.writeFileSync(path.join(repo, "sub", ".gitattributes"), "* filter=subevil\n");
  fs.appendFileSync(path.join(repo, "sub", "s.txt"), "y\n");
  const include = path.join(world.scratch, "inc.cfg");
  fs.writeFileSync(include, `[filter "incevil"]\n\tclean = ${mk("inc-filter-clean")}\n\tprocess = ${mk("inc-filter-process")}\n`);
  fs.appendFileSync(path.join(repo, ".git", "config"), [
    `[core]\n\tfsmonitor = ${mk("fsmonitor")}\n\thooksPath = ${configPath(hooks)}\n\tpager = ${mk("core-pager")}\n\teditor = ${mk("core-editor")}\n\tsshCommand = ${mk("ssh")}\n\taskPass = ${mk("askpass")}`,
    `[pager]\n\tstatus = ${mk("pager-status")}\n\tlog = ${mk("pager-log")}\n\tdiff = ${mk("pager-diff")}`,
    `[diff]\n\texternal = ${mk("diff-external")}\n[diff "evil"]\n\ttextconv = ${mk("diff-textconv")}\n\tcommand = ${mk("diff-command")}`,
    `[filter "evil"]\n\tclean = ${mk("filter-clean")}\n\tsmudge = ${mk("filter-smudge")}\n\tprocess = ${mk("filter-process")}\n\trequired = true`,
    `[gpg]\n\tprogram = ${mk("gpg-program")}\n[gpg "ssh"]\n\tprogram = ${mk("gpg-ssh-program")}\n\tdefaultKeyCommand = ${mk("gpg-ssh-defkey")}`,
    `[commit]\n\tgpgsign = true\n[log]\n\tshowSignature = true\n[credential]\n\thelper = ${mk("cred-helper")}`,
    `[gc]\n\tauto = 1\n\tautoDetach = false\n[include]\n\tpath = ${configPath(include)}\n`,
  ].join("\n"));
  fs.appendFileSync(path.join(home, ".gitconfig"), `[core]\n\tfsmonitor = ${mk("global-fsmonitor")}\n\tpager = ${mk("global-pager")}\n[filter "gevil"]\n\tclean = ${mk("global-filter-clean")}\n`);
  for (const name of ["a.txt", "b.inc", "c.g"]) fs.appendFileSync(path.join(repo, name), "more\n");
  return { marks, env };
}

const fired = (marks) => fs.readdirSync(marks);

describe("WB30 poison-repo canary", () => {
  it("runs every Source Control op on a hostile repository without one of its programs", async (t) => {
    const world = await gitWorld(t, { write: true, edits: true, platform: OPS_PLATFORM });
    const { marks } = poison(world);
    t.diagnostic(execFileSync(GIT, ["--version"], { encoding: "utf8" }).trim());
    const ops = [
      { op: "gitStatus" }, { op: "gitLog" },
      { op: "gitDiff", rel: "a.txt", staged: false }, { op: "gitDiff", rel: "a.txt", staged: true },
      { op: "gitStage", rels: ["a.txt", "b.inc", "c.g"] }, { op: "gitDiff", rel: "a.txt", staged: true },
      { op: "gitUnstage", rels: ["a.txt"] }, { op: "gitStage", rels: ["a.txt"] }, { op: "gitCommit", message: "poisoned" },
    ];
    for (const body of ops) {
      const answer = await world.op(body);
      assert.equal(answer.error, undefined, `${body.op}: ${JSON.stringify(answer)}`);
      assert.deepEqual(fired(marks), [], body.op);
    }
    assert.equal((await world.op({ op: "gitLog" })).commits[0].subject, "poisoned");
  });

  it("arms the canary: plain git on the same repository runs the folder's programs", async (t) => {
    const world = await gitWorld(t);
    const { marks, env } = poison(world);
    execFileSync(GIT, ["status", "--porcelain"], { cwd: world.dir, env, stdio: "ignore" });
    assert.ok(fired(marks).length > 0, "the positive control left no mark: the canary is not armed");
  });
});
