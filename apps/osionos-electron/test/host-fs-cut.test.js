"use strict";
// Cut and paste between "This computer" roots (groot ruling machines-writes MW22, MW24, MW29, MW30,
// MW32): the source goes to the Trash only after the copy is placed, file by file when one changed.
const { describe, it, beforeEach, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const { createHash } = require("node:crypto");
const path = require("node:path");
const { pasteRig, ID_A, ID_B } = require("./paste-rig");

// MW30: the zero-byte file a cut trashes beside its source to learn the Trash works.
const PROBE = /^(dir\/)?\.asap-trash-check-[0-9a-f-]{36}$/;

const made = [];
after(() => { for (const dir of made) fs.rmSync(dir, { recursive: true, force: true }); });
const settle = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });

describe("Cut and paste across This computer roots (MW29-MW32)", { skip: process.platform === "win32" && "Windows is off this round (LF23)" }, () => {
  let rig, win;
  const cut = (rel, root = ID_A) => win.call({ op: "clip", root, rel, mode: "cut" });
  const paste = (toDir = "", root = ID_B) => win.call({ op: "paste", root, toDir });

  beforeEach(async () => {
    rig = await pasteRig(made);
    rig.write(ID_A, "x.txt", "hello");
    rig.write(ID_A, "dir/a.md", "a");
    rig.write(ID_A, "dir/sub/b.txt", "bb");
    win = rig.window();
  });

  it("MW30 the source goes to the Trash after the copy is placed, and the clip ends", async () => {
    await cut("dir");
    assert.deepEqual(await paste(), { ok: true, pasted: true, rel: "dir", kept: [] });
    assert.equal(rig.read(ID_B, "dir/sub/b.txt"), "bb");
    assert.equal(rig.has(ID_A, "dir"), false);
    assert.deepEqual(rig.trashed.slice(1), [rig.at(ID_A, "dir")]);
    assert.match(path.relative(rig.a, rig.trashed[0]), PROBE);
    assert.deepEqual(rig.phases.map((entry) => entry.phase), ["writing", "placed", "deleting", "done"]);
    assert.deepEqual(await paste(), { error: "NotFound" });
  });

  it("MW29 nothing goes to the Trash before the journal says the copy is placed and deleting", async () => {
    const seen = [];
    rig.onPhase = async (entry) => { seen.push([entry.phase, rig.trashed.length, rig.has(ID_A, "x.txt")]); };
    await cut("x.txt");
    await paste();
    assert.deepEqual(seen, [["writing", 1, true], ["placed", 1, true], ["deleting", 1, true], ["done", 2, false]]);
  });

  it("MW30 a source file edited mid-cut is kept and reported; the rest goes to the Trash", async () => {
    rig.onPhase = async (entry) => { if (entry.phase === "placed") rig.write(ID_A, "dir/sub/b.txt", "changed"); };
    await cut("dir");
    assert.deepEqual(await paste(), { ok: true, pasted: true, rel: "dir", kept: ["dir/sub/b.txt"] });
    assert.equal(rig.read(ID_B, "dir/sub/b.txt"), "bb");
    assert.equal(rig.read(ID_A, "dir/sub/b.txt"), "changed");
    assert.equal(rig.has(ID_A, "dir/a.md"), false);
  });

  it("MW30 with no Trash a cut is refused before its box", async () => {
    win = rig.window({ trash: null });
    await cut("x.txt");
    assert.deepEqual(await paste(), { error: "Io", why: "no-trash" });
    assert.deepEqual(rig.boxes, []);
  });

  for (const [how, trash] of [
    ["rejects", async () => { throw new Error("no Trash on this volume"); }],
    ["answers but leaves the entry", async () => {}],
  ]) {
    it(`MW30 a Trash that ${how} refuses the cut before its box; nothing is placed and no probe stays`, async () => {
      win = rig.window({ trash });
      await cut("dir/a.md");
      assert.deepEqual(await paste(), { error: "Io", why: "no-trash" });
      assert.deepEqual(rig.boxes, []);
      assert.deepEqual(rig.phases, []);
      assert.deepEqual(rig.names(ID_B), []);
      assert.deepEqual(rig.names(ID_A, "dir"), ["a.md", "sub"]);
    });
  }

  it("MW30 the Trash probe sits beside the source, and a copy makes none", async () => {
    await cut("dir/a.md");
    await paste();
    assert.match(path.relative(rig.a, rig.trashed[0]), PROBE);
    assert.ok(rig.trashed[0].startsWith(rig.at(ID_A, "dir/")));
    rig.trashed.length = 0;
    await win.call({ op: "clip", root: ID_A, rel: "x.txt", mode: "copy" });
    await paste();
    assert.deepEqual(rig.trashed, []);
  });

  it("MW22 a cut needs the source's edits too; MW24 a tree holding .git is never cut", async () => {
    await cut("x.txt");
    rig.roots.edits.delete(ID_A);
    assert.deepEqual(await paste(), { error: "ReadOnly" });
    rig.roots.edits.add(ID_A);
    rig.write(ID_A, "dir/.git/HEAD", "ref");
    await cut("dir");
    assert.deepEqual(await paste(), { error: "PermissionDenied", why: "git" });
    assert.equal(rig.has(ID_A, "dir/a.md"), true);
    assert.deepEqual(rig.names(ID_B), []);
  });

  it("MW23 the box says a cut and a no leaves the source where it is", async () => {
    rig.answer = () => false;
    await cut("x.txt");
    assert.deepEqual(await paste(), { ok: true, pasted: false });
    assert.equal(rig.boxes[0].mode, "cut");
    assert.equal(rig.has(ID_A, "x.txt"), true);
  });

  it("inside one root a cut is a move with no box, and into its own folder it does nothing", async () => {
    await cut("x.txt");
    assert.deepEqual(await paste("", ID_A), { ok: true, pasted: false });
    // `from` lets the frame's open tabs follow the moved file (asap #239).
    assert.deepEqual(await paste("dir", ID_A), { ok: true, pasted: true, rel: "dir/x.txt", from: "x.txt", kept: [] });
    assert.equal(rig.read(ID_A, "dir/x.txt"), "hello");
    assert.deepEqual(rig.boxes, []);
  });

  it("MW32 a save to the file being copied waits for the copy, which holds the old bytes", async () => {
    const saved = [];
    rig.onPhase = async (entry) => {
      if (entry.phase !== "writing") return;
      const text = "new";
      saved.push(win.call({
        op: "write", root: ID_A, rel: "x.txt", data: Buffer.from(text).toString("base64"), offset: 0, total: 3,
        expect: createHash("sha256").update("hello").digest("hex"), create: false, overwrite: true,
      }));
      await settle(50);
    };
    await win.call({ op: "clip", root: ID_A, rel: "x.txt", mode: "copy" });
    await paste();
    assert.equal(rig.read(ID_B, "x.txt"), "hello");
    assert.deepEqual(await saved[0], { ok: true, saved: 3 });
    assert.equal(rig.read(ID_A, "x.txt"), "new");
  });

  it("MW32 a window runs one transfer at a time and queues at most 8", async () => {
    let release;
    const held = new Promise((resolve) => { release = resolve; });
    rig.onPhase = async (entry) => { if (entry.phase === "writing" && rig.phases.length === 1) await held; };
    await win.call({ op: "clip", root: ID_A, rel: "x.txt", mode: "copy" });
    const pastes = [];
    for (let nth = 1; nth <= 8; nth += 1) {
      pastes.push(paste());
      for (let waited = 0; rig.boxes.length < nth && waited < 400; waited += 1) await settle(5);
      assert.equal(rig.boxes.length, nth, `paste ${nth} asked its box`);
    }
    await settle(20);
    assert.equal(rig.phases.length, 1, "the others wait for the first");
    await assert.rejects(paste(), (error) => error.status === 429);
    release();
    const names = (await Promise.all(pastes)).map((answer) => answer.rel);
    assert.equal(new Set(names).size, 8);
  });
});
