"use strict";
// The pieces a copy, cut or paste is built from (machines-writes ruling W3): the window's clip
// (MW21), the walk and its caps (MW24), the verified temp and the placement that never replaces
// (MW25, MW26, MW28) and the journal that recovery reads (MW29). The paste itself is in host-fs-paste.
const { describe, it, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const { writeNonUtf8Name } = require("./support/non-utf8-name.js");

const native = (file) => import(pathToFileURL(path.join(__dirname, "..", "native", file)).href);
const made = [];
after(() => { for (const dir of made) fs.rmSync(dir, { recursive: true, force: true }); });
const tmp = (prefix) => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
  made.push(dir);
  return dir;
};
const skip = process.platform === "win32" && "Windows is off this round (LF23)";

describe("MW21 the clip", () => {
  const clipOf = (over = {}) => ({ session: "s1", rootId: "r1", rel: "a", identity: "1:2:file", mode: "copy", ...over });

  it("is taken while fresh and dies after 10 min on the wall clock alone", async () => {
    const { createClipboard } = await native("transferClip.mjs");
    let wall = 1_000_000;
    const clips = createClipboard({ now: () => wall, monotonic: () => 5 });
    clips.set(clipOf());
    assert.equal(clips.take().rel, "a");
    wall += 11 * 60_000;
    assert.equal(clips.take(), null);
  });

  it("dies after 10 min on the monotonic clock alone, and when the wall clock goes back", async () => {
    const { createClipboard } = await native("transferClip.mjs");
    let mono = 0;
    let wall = 1_000_000;
    const clips = createClipboard({ now: () => wall, monotonic: () => mono });
    clips.set(clipOf());
    mono += 10 * 60_000 + 1;
    assert.equal(clips.take(), null);
    clips.set(clipOf());
    wall -= 60_000;
    assert.equal(clips.take(), null);
  });

  it("dies with its frame session, its root, and only theirs", async () => {
    const { createClipboard } = await native("transferClip.mjs");
    const clips = createClipboard({ now: () => 0, monotonic: () => 0 });
    clips.set(clipOf());
    clips.dropSession("s2");
    clips.dropRoot("r2");
    assert.ok(clips.take());
    clips.dropSession("s1");
    assert.equal(clips.take(), null);
    clips.set(clipOf());
    clips.dropRoot("r1");
    assert.equal(clips.take(), null);
  });

  it("is a copy of what was set, so a caller holding the object cannot change it", async () => {
    const { createClipboard } = await native("transferClip.mjs");
    const clips = createClipboard({ now: () => 0, monotonic: () => 0 });
    const set = clipOf();
    clips.set(set);
    set.rel = "../../etc";
    assert.equal(clips.take().rel, "a");
    assert.ok(Object.isFrozen(clips.take()));
  });
});

describe("MW25 copy names", () => {
  it("names a copy beside its extension, then numbers it, and stops at 100", async () => {
    const { copyName } = await native("transferPlace.mjs");
    assert.equal(copyName("a.txt", 0), "a.txt");
    assert.equal(copyName("a.txt", 1), "a copy.txt");
    assert.equal(copyName("a.txt", 2), "a copy 2.txt");
    assert.equal(copyName("notes", 1), "notes copy");
    assert.equal(copyName(".env", 1), ".env copy");
    assert.equal(copyName("a.tar.gz", 1), "a.tar copy.gz");
    assert.equal(copyName("a.txt", 101), null);
  });
});

describe("MW25, MW26, MW28 the verified temp and its placement", { skip }, () => {
  it("MW26 lands a 04755 source as 0644, with the same bytes and their sha256", async () => {
    const { writeVerified } = await native("transferPlace.mjs");
    const dir = tmp("transfer-temp-");
    fs.writeFileSync(path.join(dir, "src"), "hello");
    fs.chmodSync(path.join(dir, "src"), 0o4755);
    const digest = await writeVerified(path.join(dir, "src"), path.join(dir, "out"));
    assert.equal(fs.statSync(path.join(dir, "out")).mode & 0o7777, 0o644);
    assert.equal(fs.readFileSync(path.join(dir, "out"), "utf8"), "hello");
    assert.equal(digest, "2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824");
  });

  it("MW28 answers Conflict and removes the temp when the bytes written are not the bytes read", async () => {
    const { writeVerified } = await native("transferPlace.mjs");
    const dir = tmp("transfer-temp-");
    fs.writeFileSync(path.join(dir, "src"), "hello");
    const flip = (chunk) => { const out = Buffer.from(chunk); out[0] ^= 1; return out; };
    await assert.rejects(writeVerified(path.join(dir, "src"), path.join(dir, "out"), { written: flip }), { wireCode: "Conflict" });
    assert.ok(!fs.existsSync(path.join(dir, "out")));
  });

  it("MW25 never opens over an existing temp", async () => {
    const { writeVerified } = await native("transferPlace.mjs");
    const dir = tmp("transfer-temp-");
    fs.writeFileSync(path.join(dir, "src"), "new");
    fs.writeFileSync(path.join(dir, "out"), "old");
    await assert.rejects(writeVerified(path.join(dir, "src"), path.join(dir, "out")), { code: "EEXIST" });
    assert.equal(fs.readFileSync(path.join(dir, "out"), "utf8"), "old");
  });

  it("MW25 places under the first free copy name and leaves what was there", async () => {
    const { placeUnderFreeName } = await native("transferPlace.mjs");
    const dir = tmp("transfer-place-");
    fs.writeFileSync(path.join(dir, "a.txt"), "theirs");
    fs.writeFileSync(path.join(dir, "a copy.txt"), "theirs too");
    fs.writeFileSync(path.join(dir, ".osionos-tmp"), "ours");
    const name = await placeUnderFreeName(path.join(dir, ".osionos-tmp"), dir, "a.txt", false);
    assert.equal(name, "a copy 2.txt");
    assert.equal(fs.readFileSync(path.join(dir, "a.txt"), "utf8"), "theirs");
    assert.equal(fs.readFileSync(path.join(dir, "a copy 2.txt"), "utf8"), "ours");
    assert.ok(!fs.existsSync(path.join(dir, ".osionos-tmp")));
  });

  it("MW25 a file created at the final name between the check and the place survives", async () => {
    const { placeUnderFreeName } = await native("transferPlace.mjs");
    const dir = tmp("transfer-place-");
    fs.writeFileSync(path.join(dir, ".t"), "ours");
    // The name was free when the paste looked; a program takes it right before the link.
    fs.writeFileSync(path.join(dir, "b.txt"), "raced in");
    assert.equal(await placeUnderFreeName(path.join(dir, ".t"), dir, "b.txt", false), "b copy.txt");
    assert.equal(fs.readFileSync(path.join(dir, "b.txt"), "utf8"), "raced in");
  });

  it("MW25 a folder lands by mkdir then rename over its own empty folder, never over another", async () => {
    const { placeUnderFreeName } = await native("transferPlace.mjs");
    const dir = tmp("transfer-place-");
    fs.mkdirSync(path.join(dir, ".t"));
    fs.writeFileSync(path.join(dir, ".t", "inside"), "ours");
    fs.mkdirSync(path.join(dir, "d"));
    fs.writeFileSync(path.join(dir, "d", "theirs"), "theirs");
    assert.equal(await placeUnderFreeName(path.join(dir, ".t"), dir, "d", true), "d copy");
    assert.equal(fs.readFileSync(path.join(dir, "d copy", "inside"), "utf8"), "ours");
    assert.deepEqual(fs.readdirSync(path.join(dir, "d")), ["theirs"]);
  });

  it("MW25 a file system without hard links lands by an exclusive copy", async () => {
    const { placeUnderFreeName } = await native("transferPlace.mjs");
    const dir = tmp("transfer-place-");
    fs.writeFileSync(path.join(dir, ".t"), "ours");
    fs.writeFileSync(path.join(dir, "c"), "theirs");
    const noLinks = { link: async () => { throw Object.assign(new Error("no"), { code: "EPERM" }); } };
    assert.equal(await placeUnderFreeName(path.join(dir, ".t"), dir, "c", false, noLinks), "c copy");
    assert.equal(fs.readFileSync(path.join(dir, "c"), "utf8"), "theirs");
    assert.equal(fs.readFileSync(path.join(dir, "c copy"), "utf8"), "ours");
    assert.ok(!fs.existsSync(path.join(dir, ".t")));
  });
});

describe("MW24 the walk", { skip }, () => {
  it("copies only files and folders; counts links, specials, .git and unwritable names", async () => {
    const { walkTransfer } = await native("transferWalk.mjs");
    const dir = tmp("transfer-walk-");
    fs.mkdirSync(path.join(dir, "t", "sub"), { recursive: true });
    fs.writeFileSync(path.join(dir, "t", "a"), "12345");
    fs.writeFileSync(path.join(dir, "t", "sub", "b"), "67");
    fs.symlinkSync("a", path.join(dir, "t", "link"));
    fs.mkdirSync(path.join(dir, "t", ".git"));
    const named = writeNonUtf8Name(path.join(dir, "t"), [0x66, 0xff]) ? 1 : 0;
    require("node:child_process").execFileSync("mkfifo", [path.join(dir, "t", "pipe")]);
    const walked = await walkTransfer(path.join(dir, "t"), { platform: "linux", baseBytes: 10 });
    assert.deepEqual(walked.items.map((item) => [item.rel, item.kind]), [["a", "file"], ["sub", "dir"], ["sub/b", "file"]]);
    assert.equal(walked.bytes, 7);
    assert.deepEqual(walked.skipped, { links: 1, specials: 1, git: 1, names: named });
    assert.equal(walked.holdsGit, true);
  });

  it("refuses too-large past the entry, depth or byte caps, and skips a path over the platform's cap", async () => {
    const { walkTransfer } = await native("transferWalk.mjs");
    const dir = tmp("transfer-walk-");
    fs.mkdirSync(path.join(dir, "t"));
    for (let i = 0; i < 5; i += 1) fs.writeFileSync(path.join(dir, "t", `f${i}`), "xx");
    await assert.rejects(walkTransfer(path.join(dir, "t"), { platform: "linux", baseBytes: 0, caps: { entries: 4 } }), { why: "too-large" });
    await assert.rejects(walkTransfer(path.join(dir, "t"), { platform: "linux", baseBytes: 0, caps: { bytes: 9 } }), { why: "too-large" });
    fs.mkdirSync(path.join(dir, "deep", "1", "2", "3"), { recursive: true });
    await assert.rejects(walkTransfer(path.join(dir, "deep"), { platform: "linux", baseBytes: 0, caps: { depth: 2 } }), { why: "too-large" });
    const mac = await walkTransfer(path.join(dir, "t"), { platform: "darwin", baseBytes: 1020 });
    assert.equal(mac.items.length, 0);
    assert.equal(mac.skipped.names, 5);
  });

  it("walks a single file as one item", async () => {
    const { walkTransfer } = await native("transferWalk.mjs");
    const dir = tmp("transfer-walk-");
    fs.writeFileSync(path.join(dir, "one"), "abc");
    const walked = await walkTransfer(path.join(dir, "one"), { platform: "linux", baseBytes: 0 });
    assert.equal(walked.folder, false);
    assert.deepEqual(walked.items.map((item) => item.rel), [""]);
    assert.equal(walked.bytes, 3);
  });
});

describe("MW29 the journal", { skip }, () => {
  it("removes only a temp that is ours by lstat and grammar, and reports a cut caught deleting as both kept", async () => {
    const { openJournal } = await native("transferJournal.mjs");
    const { tempName } = await native("remoteNames.mjs");
    const dir = tmp("transfer-journal-");
    const file = path.join(dir, "j", "transfers.log");
    const ours = path.join(dir, tempName("part"));
    const notOurs = path.join(dir, "keep.part");
    fs.writeFileSync(ours, "half");
    fs.writeFileSync(notOurs, "theirs");
    const first = await openJournal({ file });
    await first.record({ id: "t1", temp: ours, phase: "writing" });
    await first.record({ id: "t2", temp: notOurs, phase: "writing" });
    await first.record({ id: "t3", temp: path.join(dir, tempName("part")), phase: "deleting" });
    assert.equal(fs.statSync(file).mode & 0o777, 0o600);
    const second = await openJournal({ file });
    const report = await second.recover();
    assert.ok(!fs.existsSync(ours));
    assert.equal(fs.readFileSync(notOurs, "utf8"), "theirs");
    assert.deepEqual(report, { removed: 1, bothKept: 1 });
    assert.deepEqual(await (await openJournal({ file })).recover(), { removed: 0, bothKept: 0 });
  });

  it("leaves a machine line's temp to its link: a local file at the same path is never removed", async () => {
    const { openJournal } = await native("transferJournal.mjs");
    const { tempName } = await native("remoteNames.mjs");
    const dir = tmp("transfer-journal-");
    const file = path.join(dir, "transfers.log");
    const temp = path.join(dir, tempName("part"));
    fs.writeFileSync(temp, "a local file that shares the remote path");
    await (await openJournal({ file })).record({ id: "m1", temp, phase: "writing", machine: "0b6c2f1e" });
    assert.deepEqual(await (await openJournal({ file })).recover(), { removed: 0, bothKept: 0 });
    assert.ok(fs.existsSync(temp));
  });

  it("ignores a line whose seal does not match its key", async () => {
    const { openJournal } = await native("transferJournal.mjs");
    const { tempName } = await native("remoteNames.mjs");
    const dir = tmp("transfer-journal-");
    const file = path.join(dir, "transfers.log");
    const temp = path.join(dir, tempName("part"));
    fs.writeFileSync(temp, "theirs, named like ours");
    fs.writeFileSync(file, `${JSON.stringify({ id: "x", temp, phase: "writing", uid: process.getuid(), seal: "0".repeat(64) })}\n`, { mode: 0o600 });
    assert.deepEqual(await (await openJournal({ file })).recover(), { removed: 0, bothKept: 0 });
    assert.ok(fs.existsSync(temp));
  });
});

describe("MW25 two source names that land as one", { skip }, () => {
  it("refuse the folder copy as name-clash and leave no temp", async () => {
    const { runTransfer } = await native("transferRun.mjs");
    const source = tmp("clash-src-");
    const dest = tmp("clash-dest-");
    fs.writeFileSync(path.join(source, "a"), "a");
    // Stands in for "A" and "a" on a case-folding destination: the walk names one landing twice.
    const walk = { folder: true, bytes: 2, skipped: {}, items: [{ rel: "a", kind: "file", size: 1 }, { rel: "a", kind: "file", size: 1 }] };
    const deps = {
      journal: { record: async () => {} }, inTurnFile: (_key, task) => task(), report: () => {},
      freeBytes: async () => 1024 ** 3, trash: null, platform: process.platform,
    };
    const ends = { entry: source, sourceRel: "dir", destDir: dest, name: "dir", walk };
    await assert.rejects(runTransfer(deps, ends, false), (error) => error.wireCode === "AlreadyExists" && error.why === "name-clash");
    assert.deepEqual(fs.readdirSync(dest), []);
  });
});
