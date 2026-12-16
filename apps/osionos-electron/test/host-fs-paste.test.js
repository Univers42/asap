"use strict";
// Copy and paste between "This computer" roots (groot ruling machines-writes W3, MW21-MW28): the clip
// lives in main, a paste names only where to, never replaces, and main's own box words it.
const { describe, it, beforeEach, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { pasteRig, ID_A, ID_B } = require("./paste-rig");

const made = [];
after(() => { for (const dir of made) fs.rmSync(dir, { recursive: true, force: true }); });
const ELEVEN_MINUTES = 11 * 60_000;

describe("Copy and paste across This computer roots (MW21-MW28)", { skip: process.platform === "win32" && "Windows is off this round (LF23)" }, () => {
  let rig, win;
  const clip = (rel, mode = "copy", root = ID_A, at = win) => at.call({ op: "clip", root, rel, mode });
  const paste = (toDir = "", root = ID_B, at = win) => at.call({ op: "paste", root, toDir });

  beforeEach(async () => {
    rig = await pasteRig(made);
    rig.write(ID_A, "x.txt", "hello");
    rig.write(ID_A, "dir/a.md", "a");
    rig.write(ID_A, "dir/sub/b.txt", "bb");
    win = rig.window();
  });

  it("MW25 a copy lands under its own name, then as “copy” and “copy 2”, and the source stays", async () => {
    assert.deepEqual(await clip("x.txt"), { ok: true });
    assert.deepEqual(await paste(), { ok: true, pasted: true, rel: "x.txt", kept: [] });
    assert.deepEqual(await paste(), { ok: true, pasted: true, rel: "x copy.txt", kept: [] });
    assert.deepEqual(await paste(), { ok: true, pasted: true, rel: "x copy 2.txt", kept: [] });
    assert.deepEqual(rig.names(ID_B), ["x copy 2.txt", "x copy.txt", "x.txt"]);
    assert.equal(rig.read(ID_B, "x copy 2.txt"), "hello");
    assert.equal(rig.read(ID_A, "x.txt"), "hello");
  });

  it("MW25 a folder copies whole into a sub-folder, dirs 0755, and no temp is left", async () => {
    fs.mkdirSync(rig.at(ID_B, "into"));
    await clip("dir");
    assert.deepEqual(await paste("into"), { ok: true, pasted: true, rel: "into/dir", kept: [] });
    assert.equal(rig.read(ID_B, "into/dir/sub/b.txt"), "bb");
    assert.equal(fs.statSync(rig.at(ID_B, "into/dir/sub")).mode & 0o7777, 0o755);
    assert.deepEqual(rig.names(ID_B, "into"), ["dir"]);
  });

  it("MW25 a file made at the final name while the box is open still wins; the copy takes the next name", async () => {
    await clip("x.txt");
    rig.answer = () => { rig.write(ID_B, "x.txt", "theirs"); return true; };
    assert.deepEqual(await paste(), { ok: true, pasted: true, rel: "x copy.txt", kept: [] });
    assert.equal(rig.read(ID_B, "x.txt"), "theirs");
  });

  it("MW26 a 04755 source file lands 0644", async () => {
    fs.chmodSync(rig.at(ID_A, "x.txt"), 0o4755);
    await clip("x.txt");
    await paste();
    assert.equal(fs.statSync(rig.at(ID_B, "x.txt")).mode & 0o7777, 0o644);
  });

  it("MW21 no clip, another window's clip, and a clip past 10 minutes on either clock answer NotFound", async () => {
    assert.deepEqual(await paste(), { error: "NotFound" });
    await clip("x.txt");
    assert.deepEqual(await paste("", ID_B, rig.window()), { error: "NotFound" });
    rig.clock += ELEVEN_MINUTES;
    assert.deepEqual(await paste(), { error: "NotFound" });
    rig.clock -= ELEVEN_MINUTES;
    await clip("x.txt");
    rig.mono += ELEVEN_MINUTES;
    assert.deepEqual(await paste(), { error: "NotFound" });
    rig.mono = 0;
    await clip("x.txt");
    rig.clock -= 1000;
    assert.deepEqual(await paste(), { error: "NotFound" }, "a clock set back is not trusted");
    assert.deepEqual(rig.names(ID_B), []);
  });

  it("MW21 another frame of the same window pastes; the clip ends with its frame session and its root", async () => {
    const other = win.sessions.hello("1:2");
    const there = { call: (request) => win.sessions.call(other, "1:2", request) };
    await clip("x.txt");
    assert.equal((await paste("", ID_B, there)).pasted, true);
    win.sessions.closeAll();
    win = rig.window();
    assert.deepEqual(await paste(), { error: "NotFound" });
    await clip("x.txt");
    assert.deepEqual(await win.call({ op: "removeRoot", root: ID_A }), { ok: true });
    rig.roots.map.set(ID_A, rig.a);
    assert.deepEqual(await paste(), { error: "NotFound" });
  });

  it("MW21 a clip names an entry that exists; a missing one or a bad mode is refused", async () => {
    assert.deepEqual(await clip("none"), { error: "NotFound" });
    assert.deepEqual(await clip("x.txt", "move"), { error: "Unsupported" });
    assert.deepEqual(await clip(""), { error: "PermissionDenied" });
  });

  it("MW22 the entry is checked again: replaced since the copy is Conflict, gone is NotFound", async () => {
    await clip("x.txt");
    fs.rmSync(rig.at(ID_A, "x.txt"));
    rig.write(ID_A, "x.txt", "other");
    assert.deepEqual(await paste(), { error: "Conflict" });
    fs.rmSync(rig.at(ID_A, "x.txt"));
    assert.deepEqual(await paste(), { error: "NotFound", why: "source-gone" });
    assert.deepEqual(rig.names(ID_B), []);
  });

  it("MW22 the destination must allow edits; a copy out of a read-only root is fine", async () => {
    await clip("x.txt");
    rig.roots.edits.delete(ID_B);
    assert.deepEqual(await paste(), { error: "ReadOnly" });
    rig.roots.edits.add(ID_B);
    rig.roots.edits.delete(ID_A);
    assert.equal((await paste()).pasted, true);
    rig.roots.map.delete(ID_A);
    assert.deepEqual(await paste(), { error: "PermissionDenied" });
  });

  it("MW22 a folder never pastes into itself or under it, and toDir must be a folder", async () => {
    await clip("dir");
    assert.deepEqual(await paste("dir", ID_A), { error: "Unsupported" });
    assert.deepEqual(await paste("dir/sub", ID_A), { error: "Unsupported" });
    rig.write(ID_B, "file");
    assert.deepEqual(await paste("file"), { error: "NotADirectory" });
    assert.deepEqual(await paste("none"), { error: "NotFound", why: "target-gone" });
    assert.deepEqual(await paste(".git"), { error: "PermissionDenied" });
  });

  it("MW23 main's box names both folders, the counts and bytes from its own walk; a no changes nothing", async () => {
    await clip("dir");
    rig.answer = () => false;
    assert.deepEqual(await paste(), { ok: true, pasted: false });
    assert.deepEqual(rig.boxes, [{
      mode: "copy", from: "~/aa", to: "~/cc", fromDir: "", toDir: "", name: "dir", folder: true, count: 3, bytes: 3,
      skipped: { links: 0, specials: 0, git: 0, names: 0 },
    }]);
    assert.deepEqual(rig.names(ID_B), []);
  });

  it("MW24 links, a .git and a fifo are skipped and counted, and the rest is copied", async () => {
    fs.symlinkSync(rig.at(ID_A, "x.txt"), rig.at(ID_A, "dir/link"));
    rig.write(ID_A, "dir/.git/HEAD", "ref");
    const { execFileSync } = require("node:child_process");
    execFileSync("mkfifo", [rig.at(ID_A, "dir/pipe")]);
    await clip("dir");
    assert.equal((await paste()).pasted, true);
    assert.deepEqual(rig.boxes[0].skipped, { links: 1, specials: 1, git: 1, names: 0 });
    assert.deepEqual(rig.names(ID_B, "dir"), ["a.md", "sub"]);
  });

  it("MW27 too little free space is NoSpace before any byte; a read that fails removes the temp", async () => {
    await clip("dir");
    rig.freeBytes = async () => 2;
    assert.deepEqual(await paste(), { error: "NoSpace" });
    assert.deepEqual(rig.names(ID_B), []);
    rig.freeBytes = async () => 1024 ** 4;
    fs.chmodSync(rig.at(ID_A, "dir/sub/b.txt"), 0);
    assert.deepEqual(await paste(), { error: "PermissionDenied" });
    assert.deepEqual(rig.names(ID_B), []);
    fs.chmodSync(rig.at(ID_A, "dir/sub/b.txt"), 0o644);
  });

  it("MW29 the journal records each temp before it exists, then its placement", async () => {
    const seen = [];
    rig.onPhase = async (entry) => { seen.push([entry.phase, fs.existsSync(entry.temp)]); };
    await clip("dir");
    await paste();
    assert.deepEqual(seen, [["writing", false], ["placed", false]]);
    assert.match(path.basename(rig.phases[0].temp), /^\.osionos-[0-9a-f]{32}\.part$/);
    assert.equal(path.dirname(rig.phases[0].temp), rig.b);
  });

  it("duplicate copies an entry beside itself as its “copy”, past main's box", async () => {
    assert.deepEqual(await win.call({ op: "duplicate", root: ID_A, rel: "dir/a.md" }), { ok: true, pasted: true, rel: "dir/a copy.md", kept: [] });
    assert.equal(rig.read(ID_A, "dir/a copy.md"), "a");
    assert.equal(rig.boxes[0].from, "~/aa");
    assert.equal(rig.boxes[0].to, "~/aa");
  });

  it("reports progress to the frame as files land", async () => {
    await clip("dir");
    await paste();
    const { events } = win.sessions.events(win.id, "1:1", 0);
    assert.deepEqual(events.filter((event) => event.op === "transfer").at(-1), { seq: events.at(-1).seq, op: "transfer", done: 2, total: 2 });
  });
});
