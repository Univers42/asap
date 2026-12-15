"use strict";

const { describe, it, beforeEach, afterEach } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const { execFileSync } = require("node:child_process");

const mode = (file) => fs.statSync(file).mode & 0o7777;

it("never changes permissions through a path", () => {
  const source = fs.readFileSync(path.join(__dirname, "../native/hostFsMode.mjs"), "utf8");
  assert.doesNotMatch(source.replaceAll("fd.chmod(", ""), /\bl?chmod(?:Sync)?\b/);
});

describe("owner write bit", { skip: process.platform === "win32" }, () => {
  let dir, root, entry, outside, options, expect, liftCause, changeOwnerWrite, lockable;
  beforeEach(async () => {
    ({ liftCause, changeOwnerWrite, lockable } = await import("../native/hostFsMode.mjs"));
    dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "file-mode-")));
    root = path.join(dir, "root");
    fs.mkdirSync(root);
    entry = path.join(root, "a");
    outside = path.join(dir, "outside");
    for (const file of [entry, outside]) fs.writeFileSync(file, "", { mode: 0o444 });
    expect = fs.lstatSync(entry);
    options = { platform: "linux", uid: process.getuid(), entry, rel: "a", isReadOnly: async () => true };
  });
  afterEach(() => {
    fs.chmodSync(root, 0o700);
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const lift = (verify = async () => false) => changeOwnerWrite(entry, { lift: true, expect, verify });

  for (const [name, link] of [["symlink", fs.symlinkSync], ["hard link", fs.linkSync]]) {
    it("refuses an outside " + name, async () => {
      fs.unlinkSync(entry);
      link(outside, entry);
      assert.equal(await liftCause(options), false);
      await assert.rejects(lift());
      assert.equal(mode(outside), 0o444);
    });
  }

  it("does not block when a FIFO replaces a file", async () => {
    fs.unlinkSync(entry);
    execFileSync("mkfifo", [entry]);
    const start = performance.now();
    assert.equal(await liftCause(options), false);
    await assert.rejects(lift(), { wireCode: "Conflict" });
    assert.ok(performance.now() - start < 100);
  });

  it("refuses a 555 parent", async () => {
    fs.chmodSync(root, 0o555);
    assert.equal(await liftCause(options), false);
  });

  for (const uid of [0, (process.getuid?.() ?? 1) + 1]) {
    it("refuses uid " + uid, async () => {
      assert.equal(await liftCause({ ...options, uid }), false);
    });
  }

  for (const bits of [0o4444, 0o2444, 0o644]) {
    it("refuses mode " + bits.toString(8), async () => {
      fs.chmodSync(entry, bits);
      assert.equal(await liftCause(options), false);
    });
  }

  for (const code of ["EROFS", "EPERM"]) {
    it("refuses " + code + " even with the owner bit clear", async () => {
      let checked = false;
      const isReadOnly = () => {
        checked = true;
        throw Object.assign(new Error(), { code });
      };
      assert.equal(await liftCause({ ...options, platform: "darwin", isReadOnly }), false);
      assert.ok(checked);
    });
  }

  it("restores the original mode when an ACL still denies access", async () => {
    await assert.rejects(lift(async () => true), { wireCode: "PermissionDenied" });
    assert.equal(mode(entry), 0o444);
  });

  it("closes handles on refusal and success", { skip: process.platform !== "linux" }, async () => {
    const count = () => fs.readdirSync("/proc/self/fd").length;
    const before = count();
    await assert.rejects(lift(async () => true));
    await lift();
    assert.equal(count(), before);
  });

  for (const bits of [0o664, 0o644, 0o600]) {
    it("round trips " + bits.toString(8), async () => {
      fs.chmodSync(entry, bits);
      assert.equal(await lockable(options), true);
      await changeOwnerWrite(entry, { lift: false, expect: fs.lstatSync(entry), verify: async () => true });
      assert.equal(mode(entry), bits - 0o200);
      assert.equal(await liftCause(options), true);
      expect = fs.lstatSync(entry);
      await lift();
      assert.equal(mode(entry), bits);
    });
  }
});
