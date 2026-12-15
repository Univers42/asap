// The rules a save passes before the Connector's fs-save runs (ADR 0099): a mandatory check
// against the disk (LF35), nothing under `.git` by name or by link (LF12, LF37), the files main
// asks about first, and one save per file at a time (LF36).
const { describe, it, before } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { pathToFileURL } = require("node:url");

const modulePath = path.join(__dirname, "..", "native", "hostFsWrites.mjs");
const HASH = "a".repeat(64);

describe("hostFsWrites (ADR 0099)", { skip: process.platform === "win32" && "Windows is off this round (LF23)" }, () => {
  let writes;
  before(async () => { writes = await import(pathToFileURL(modulePath).href); });

  it("accepts a hash over an existing file or null for a new one, and nothing else (LF35)", () => {
    const table = [
      [{ expect: HASH, create: false, overwrite: true }, "replace"],
      [{ expect: null, create: true, overwrite: false }, "create"],
      [{ expect: "any", create: false, overwrite: true }, null],
      [{ expect: "any", create: true, overwrite: true }, null],
      [{ expect: HASH, create: true, overwrite: true }, null],
      [{ expect: HASH, create: false, overwrite: false }, null],
      [{ expect: null, create: true, overwrite: true }, null],
      [{ expect: null, create: false, overwrite: false }, null],
      [{ expect: HASH.toUpperCase(), create: false, overwrite: true }, null],
      [{ expect: undefined, create: true, overwrite: false }, null],
    ];
    for (const [request, mode] of table) assert.equal(writes.saveMode(request), mode, JSON.stringify(request));
  });

  it("finds .git anywhere in a path, in any letter case (LF12)", () => {
    for (const rel of [".git", ".GIT", ".Git/HEAD", "a/.git/hooks/x", "sub/.git", ".git/config", "a\\.git\\config"]) assert.equal(writes.touchesGit(rel), true, rel);
    for (const rel of ["a.git", ".gitignore", ".github/workflows/ci.yml", "src/git/.gitkeep", "my.git/x"]) assert.equal(writes.touchesGit(rel), false, rel);
  });

  it("names the files tools run, and leaves the rest alone (LF37)", () => {
    const table = [
      [".envrc", ".envrc"], ["app/.ENVRC", ".envrc"], [".npmrc", ".npmrc"], [".vscode/settings.json", ".vscode/"],
      ["pkg/.vscode/tasks.json", ".vscode/"], [".github/workflows/ci.yml", ".github/workflows/"], [".husky/pre-commit", ".husky/"],
      [".github/CODEOWNERS", null], [".vscode", null], ["workflows/ci.yml", null], ["README.omd", null], [".env", null],
    ];
    for (const [rel, pattern] of table) assert.equal(writes.sensitivePattern(rel), pattern, rel);
  });

  it("names the shell start files, the account's own config and the folders a login runs, in any case (MW17)", () => {
    const table = [
      [".bashrc", ".bashrc"], [".zshrc", ".zshrc"], [".profile", ".profile"], [".bash_profile", ".bash_profile"],
      [".zprofile", ".zprofile"], [".zshenv", ".zshenv"], [".bash_login", ".bash_login"], ["sub/.BASHRC", ".bashrc"],
      [".gitconfig", ".gitconfig"], [".pam_environment", ".pam_environment"], [".ssh/authorized_keys", ".ssh/"],
      [".ssh/x", ".ssh/"], [".config/autostart/a.desktop", ".config/autostart/"],
      [".config/systemd/user/a.service", ".config/systemd/user/"], ["Library/LaunchAgents/a.plist", "Library/LaunchAgents/"],
      ["library/launchagents/a.plist", "Library/LaunchAgents/"], [".local/bin/tool", ".local/bin/"], ["bin/tool", "bin/"],
      [".config/x.toml", null], [".ssh", null], ["bin", null], ["binary/x", null], [".local/share/x", null], ["profile", null],
    ];
    for (const [rel, pattern] of table) assert.equal(writes.sensitivePattern(rel), pattern, rel);
  });

  it("refuses a save that lands under .git through a link, and a new file named into it (LF37)", async () => {
    const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "host-fs-writes-")));
    try {
      fs.mkdirSync(path.join(root, ".git"));
      fs.writeFileSync(path.join(root, ".git", "config"), "[core]");
      fs.symlinkSync(path.join(root, ".git", "config"), path.join(root, "x"));
      fs.symlinkSync(path.join(root, ".git"), path.join(root, "meta"));
      fs.writeFileSync(path.join(root, "notes.omd"), "hi");
      for (const rel of ["x", "meta/new-hook", ".Git/HEAD", ".git/config", "sub/.git"]) {
        await assert.rejects(writes.saveLanding(root, rel), { wireCode: "PermissionDenied" }, rel);
      }
      assert.equal(await writes.saveLanding(root, "notes.omd"), path.join(root, "notes.omd"));
      assert.equal(await writes.saveLanding(root, "fresh.omd"), path.join(root, "fresh.omd"));
      await assert.rejects(writes.saveLanding(root, "../outside"), { wireCode: "PermissionDenied" });
      await assert.rejects(writes.saveLanding(root, "gone/fresh.omd"), { wireCode: "NotFound" });
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it("runs the tasks of one key in arrival order and lets other keys through (LF36)", async () => {
    const inTurn = writes.createKeyedQueue();
    const order = [];
    let release;
    const held = new Promise((resolve) => { release = resolve; });
    const first = inTurn("a", async () => { await held; order.push("a1"); });
    const second = inTurn("a", async () => { order.push("a2"); });
    await inTurn("b", async () => { order.push("b1"); });
    assert.deepEqual(order, ["b1"]);
    release();
    await Promise.all([first, second]);
    assert.deepEqual(order, ["b1", "a1", "a2"]);
  });

  it("keeps a key's queue going after a task fails", async () => {
    const inTurn = writes.createKeyedQueue();
    await assert.rejects(inTurn("a", async () => { throw new Error("no"); }), /no/);
    assert.equal(await inTurn("a", async () => "next"), "next");
  });
});
