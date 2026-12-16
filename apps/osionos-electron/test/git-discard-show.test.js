// Source Control's Discard and a commit's changes (ruling scm-row-menus SR1-SR14, asap #236): the owner's
// current bytes go to the Trash before git restores a file, a stale row or a filtered path is refused before
// anything moves, and only a commit gitLog serves is shown.
const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { gitWorld, git } = require("./support/git-world.js");
const { discardBox } = require("../desktop-git");

const skip = process.platform === "win32" && "Windows is off this round (LF23)";
const ON = { write: true, edits: true };
const read = (world, rel) => fs.readFileSync(path.join(world.dir, rel), "utf8");
const trashed = (world, name) => fs.readFileSync(path.join(world.trashDir, name), "utf8");
const statusOf = (dir) => git(dir, "status", "--porcelain=v1").trimEnd();

describe("Source Control Discard (SR1-SR10)", { skip }, () => {
  it("puts a changed file's current bytes in the Trash, then restores its committed version (SR3)", async (t) => {
    const world = await gitWorld(t, ON);
    fs.writeFileSync(path.join(world.dir, "a.txt"), "my work\n");
    assert.deepEqual(await world.op({ op: "gitDiscard", rel: "a.txt", kind: "changed" }), { ok: true, discarded: true });
    assert.equal(read(world, "a.txt"), "one\n");
    assert.equal(trashed(world, "a.txt"), "my work\n");
    assert.deepEqual(world.discardBoxes, [{ name: "a.txt", untracked: false }]);
    assert.equal(statusOf(world.dir), "");
  });

  it("restores a file deleted from the working tree with no Trash step (SR4)", async (t) => {
    const world = await gitWorld(t, ON);
    fs.rmSync(path.join(world.dir, "a.txt"));
    assert.deepEqual(await world.op({ op: "gitDiscard", rel: "a.txt", kind: "changed" }), { ok: true, discarded: true });
    assert.equal(read(world, "a.txt"), "one\n");
    assert.equal(fs.existsSync(world.trashDir), false);
  });

  it("moves an untracked file to the Trash and runs no git write (SR6)", async (t) => {
    const world = await gitWorld(t, ON);
    fs.writeFileSync(path.join(world.dir, "new.txt"), "draft\n");
    world.spawned.length = 0;
    assert.deepEqual(await world.op({ op: "gitDiscard", rel: "new.txt", kind: "untracked" }), { ok: true, discarded: true });
    assert.equal(trashed(world, "new.txt"), "draft\n");
    assert.equal(fs.existsSync(path.join(world.dir, "new.txt")), false);
    assert.deepEqual(world.spawned.filter((args) => args[0] === "restore"), []);
    assert.deepEqual(world.discardBoxes, [{ name: "new.txt", untracked: true }]);
  });

  it("changes nothing on Cancel", async (t) => {
    const world = await gitWorld(t, { ...ON, discardAnswer: false });
    fs.writeFileSync(path.join(world.dir, "a.txt"), "my work\n");
    assert.deepEqual(await world.op({ op: "gitDiscard", rel: "a.txt", kind: "changed" }), { ok: true, discarded: false });
    assert.equal(read(world, "a.txt"), "my work\n");
    assert.equal(fs.existsSync(world.trashDir), false);
  });

  it("answers Conflict for a stale row of either kind, before any box (SR1 SR2)", async (t) => {
    const world = await gitWorld(t, ON);
    fs.writeFileSync(path.join(world.dir, "new.txt"), "draft\n");
    fs.writeFileSync(path.join(world.dir, "a.txt"), "staged\n");
    git(world.dir, "add", "a.txt");
    for (const body of [
      { rel: "a.txt", kind: "changed" },
      { rel: "a.txt", kind: "untracked" },
      { rel: "new.txt", kind: "changed" },
      { rel: "gone.txt", kind: "untracked" },
    ]) assert.deepEqual(await world.op({ op: "gitDiscard", ...body }), { error: "Conflict" }, JSON.stringify(body));
    assert.deepEqual(world.discardBoxes, []);
  });

  it("answers Conflict when the file is swapped while the box is open, and nothing moves", async (t) => {
    const world = await gitWorld(t, {
      ...ON,
      discardAnswer: () => {
        const page = path.join(world.dir, "a.txt");
        fs.rmSync(page);
        fs.writeFileSync(page, "swapped\n");
        return true;
      },
    });
    fs.writeFileSync(path.join(world.dir, "a.txt"), "my work\n");
    assert.deepEqual(await world.op({ op: "gitDiscard", rel: "a.txt", kind: "changed" }), { error: "Conflict" });
    assert.equal(read(world, "a.txt"), "swapped\n");
    assert.equal(fs.existsSync(world.trashDir), false);
  });

  it("restores nothing when the Trash fails, and refuses a link and a missing Trash (SR3)", async (t) => {
    const failing = await gitWorld(t, { ...ON, trash: async () => { throw new Error("no trash here"); } });
    fs.writeFileSync(path.join(failing.dir, "a.txt"), "my work\n");
    assert.deepEqual(await failing.op({ op: "gitDiscard", rel: "a.txt", kind: "changed" }), { error: "Io", why: "no-trash" });
    assert.equal(read(failing, "a.txt"), "my work\n");
    assert.deepEqual(failing.spawned.filter((args) => args[0] === "restore"), []);

    const none = await gitWorld(t, { ...ON, trash: null });
    fs.writeFileSync(path.join(none.dir, "a.txt"), "my work\n");
    assert.deepEqual(await none.op({ op: "gitDiscard", rel: "a.txt", kind: "changed" }), { error: "Io", why: "no-trash" });
    assert.deepEqual(none.discardBoxes, []);

    const linked = await gitWorld(t, ON);
    fs.symlinkSync("a.txt", path.join(linked.dir, "link.txt"));
    assert.deepEqual(await linked.op({ op: "gitDiscard", rel: "link.txt", kind: "untracked" }), { error: "Unsupported", why: "link" });
    assert.equal(fs.lstatSync(path.join(linked.dir, "link.txt")).isSymbolicLink(), true);
  });

  it("names a restore that failed after the Trash step, and the bytes are in the Trash (SR3)", async (t) => {
    const world = await gitWorld(t, { ...ON, failVerb: "restore" });
    fs.writeFileSync(path.join(world.dir, "a.txt"), "my work\n");
    assert.deepEqual(await world.op({ op: "gitDiscard", rel: "a.txt", kind: "changed" }), { error: "Io", why: "restore-failed" });
    assert.equal(trashed(world, "a.txt"), "my work\n");
    const gone = await gitWorld(t, { ...ON, failVerb: "restore" });
    fs.rmSync(path.join(gone.dir, "a.txt"));
    assert.deepEqual(await gone.op({ op: "gitDiscard", rel: "a.txt", kind: "changed" }), { error: "Io", why: "git-failed" });
  });

  it("refuses a path a filter driver covers, before any box (SR5)", async (t) => {
    const world = await gitWorld(t, ON);
    fs.writeFileSync(path.join(world.dir, ".gitattributes"), "*.bin filter=lfs\n");
    fs.writeFileSync(path.join(world.dir, "big.bin"), "pointer\n");
    git(world.dir, "add", ".gitattributes", "big.bin");
    git(world.dir, "commit", "-q", "-m", "bin");
    fs.writeFileSync(path.join(world.dir, "big.bin"), "real content\n");
    assert.deepEqual(await world.op({ op: "gitDiscard", rel: "big.bin", kind: "changed" }), { error: "Unsupported", why: "git-filter" });
    assert.equal(read(world, "big.bin"), "real content\n");
    assert.deepEqual(world.discardBoxes, []);
  });

  it("holds Discard behind the write flag, the folder's edits and Windows, like stage (SR8)", async (t) => {
    const off = await gitWorld(t, { edits: true });
    assert.deepEqual(await off.op({ op: "gitDiscard", rel: "a.txt", kind: "changed" }), { error: "Unsupported", why: "git-off" });
    const held = await gitWorld(t, { write: true, edits: false });
    fs.writeFileSync(path.join(held.dir, "a.txt"), "my work\n");
    assert.equal((await held.op({ op: "gitDiscard", rel: "a.txt", kind: "changed" })).error, "ReadOnly");
    const windows = await gitWorld(t, { ...ON, platform: "win32" });
    assert.deepEqual(await windows.op({ op: "gitDiscard", rel: "a.txt", kind: "changed" }), { error: "ReadOnly", why: "read-only" });
  });

  it("refuses a bad shape at the gate: another kind, .git, an extra field", async (t) => {
    const world = await gitWorld(t, ON);
    for (const body of [{ rel: "a.txt", kind: "staged" }, { rel: ".git/config", kind: "changed" }, { rel: "a.txt", kind: "changed", force: true }, { rel: "", kind: "untracked" }]) {
      assert.equal((await world.ask({ session: world.session, root: "a".repeat(16), op: "gitDiscard", ...body })).status, 400, JSON.stringify(body));
    }
  });

  it("says where the owner's bytes go, with Cancel first (SR7)", () => {
    assert.deepEqual(discardBox({ name: "a.txt", untracked: false }).buttons, ["Cancel", "Discard Changes"]);
    assert.match(discardBox({ name: "a.txt", untracked: false }).detail, /current version goes to the Trash/u);
    assert.deepEqual(discardBox({ name: "n\u202e.txt", untracked: true }).buttons, ["Cancel", "Move to Trash"]);
    assert.match(discardBox({ name: "n\u202e.txt", untracked: true }).message, /n\\u\{202e\}\.txt/u);
  });
});

describe("Source Control: a commit's changes (SR11-SR14)", { skip }, () => {
  it("shows a commit the log serves, as its diff with no header", async (t) => {
    const world = await gitWorld(t);
    fs.writeFileSync(path.join(world.dir, "a.txt"), "two\n");
    git(world.dir, "commit", "-q", "-am", "second");
    const hash = git(world.dir, "rev-parse", "HEAD").trim();
    const { text } = await world.op({ op: "gitShow", hash });
    assert.match(text, /^diff --git a\/a\.txt b\/a\.txt/u);
    assert.match(text, /^-one$/mu);
    assert.match(text, /^\+two$/mu);
  });

  it("refuses an id outside the log as NotFound, and a short, uppercase or option-like one at the gate", async (t) => {
    const world = await gitWorld(t);
    const blob = git(world.dir, "rev-parse", "HEAD:a.txt").trim();
    assert.deepEqual(await world.op({ op: "gitShow", hash: blob }), { error: "NotFound" });
    const hash = git(world.dir, "rev-parse", "HEAD").trim();
    for (const odd of [hash.slice(0, 7), hash.toUpperCase(), `--output=${hash}`, `${hash}\n`]) {
      assert.equal((await world.ask({ session: world.session, root: "a".repeat(16), op: "gitShow", hash: odd })).status, 400, odd);
    }
  });

  it("answers git-off for a show while reads are off", async (t) => {
    const world = await gitWorld(t, { read: false });
    const hash = git(world.dir, "rev-parse", "HEAD").trim();
    assert.deepEqual(await world.op({ op: "gitShow", hash }), { error: "Unsupported", why: "git-off" });
  });
});
