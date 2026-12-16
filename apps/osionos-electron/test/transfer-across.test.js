"use strict";
// Copy, cut and paste between this computer and a machine folder (groot ruling machines-writes
// MW21-MW32, MW15 for a machine source): main's box, verified bytes, a free name, nothing left behind.
const { describe, it, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const { machinePasteWorld, MACHINE, ID_A, ID_B } = require("./support/machine-paste-world.js");
const { sftpServerSkipReason } = require("./support/fake-sftp-server.js");

const made = [];
after(() => { for (const dir of made) fs.rmSync(dir, { recursive: true, force: true }); });

const modeOf = (file) => fs.statSync(file).mode & 0o777;

describe("paste across this computer and a machine", { skip: sftpServerSkipReason() ?? false }, () => {
  it("copies a local folder onto the machine with every byte read back and no temp left", async (t) => {
    const at = await machinePasteWorld(t, made);
    at.rig.write(ID_A, "dir/x.md", "hello");
    at.rig.write(ID_A, "dir/deep/y.bin", "y".repeat(700_000));
    assert.deepEqual(await at.call({ op: "clip", root: ID_A, rel: "dir", mode: "copy" }), { ok: true });
    const answer = await at.call({ op: "paste", root: at.machineRoot, toDir: "" });
    assert.deepEqual(answer, { ok: true, pasted: true, rel: "dir", kept: [] });
    assert.equal(fs.readFileSync(at.onMachine("dir/x.md"), "utf8"), "hello");
    assert.equal(fs.readFileSync(at.onMachine("dir/deep/y.bin"), "utf8"), "y".repeat(700_000));
    assert.equal(modeOf(at.onMachine("dir/x.md")), 0o644);
    assert.equal(modeOf(at.onMachine("dir/deep")), 0o755);
    assert.deepEqual(at.ours(at.notes), []);
    const [box] = at.rig.boxes;
    assert.equal(box.mode, "copy");
    assert.equal(box.to, "~/notes");
    assert.equal(box.count, 3);
    const writing = at.rig.phases.find((line) => line.phase === "writing");
    assert.equal(writing.machine, MACHINE);
    at.assertNoLeak();
  });

  it("lands a copy under a free copy name when the name is taken on the machine", async (t) => {
    const at = await machinePasteWorld(t, made);
    at.rig.write(ID_A, "doc.md", "new");
    fs.writeFileSync(at.onMachine("doc.md"), "theirs");
    await at.call({ op: "clip", root: ID_A, rel: "doc.md", mode: "copy" });
    const answer = await at.call({ op: "paste", root: at.machineRoot, toDir: "" });
    assert.equal(answer.rel, "doc copy.md");
    assert.equal(fs.readFileSync(at.onMachine("doc.md"), "utf8"), "theirs");
    assert.equal(fs.readFileSync(at.onMachine("doc copy.md"), "utf8"), "new");
  });

  it("copies a machine file to this computer and leaves the machine as it was", async (t) => {
    const at = await machinePasteWorld(t, made);
    fs.writeFileSync(at.onMachine("n.md"), "from far");
    assert.deepEqual(await at.call({ op: "clip", root: at.machineRoot, rel: "n.md", mode: "copy" }), { ok: true });
    const answer = await at.call({ op: "paste", root: ID_B, toDir: "" });
    assert.deepEqual(answer, { ok: true, pasted: true, rel: "n.md", kept: [] });
    assert.equal(at.rig.read(ID_B, "n.md"), "from far");
    assert.equal(fs.readFileSync(at.onMachine("n.md"), "utf8"), "from far");
    assert.equal(at.rig.boxes[0].from, "~/notes");
    at.assertNoLeak();
  });

  it("deletes a machine cut source permanently once its copy is placed, and says so in the box", async (t) => {
    const at = await machinePasteWorld(t, made);
    fs.mkdirSync(at.onMachine("folder/inner"), { recursive: true });
    // Caveat: this fixture sets its folders to 0755 because umask 0002 here makes them group-writable,
    // which is rightly refused as shared-path (MW6); the test does not cover a 0775 tree.
    for (const dir of ["folder", "folder/inner"]) fs.chmodSync(at.onMachine(dir), 0o755);
    fs.writeFileSync(at.onMachine("folder/f.md"), "f");
    fs.writeFileSync(at.onMachine("folder/inner/g.md"), "g");
    await at.call({ op: "clip", root: at.machineRoot, rel: "folder", mode: "cut" });
    const answer = await at.call({ op: "paste", root: ID_B, toDir: "" });
    assert.deepEqual(answer, { ok: true, pasted: true, rel: "folder", kept: [] });
    assert.equal(at.rig.read(ID_B, "folder/inner/g.md"), "g");
    assert.equal(fs.existsSync(at.onMachine("folder")), false);
    assert.deepEqual(at.rig.trashed, []);
    assert.equal(at.rig.boxes[0].mode, "cut");
    assert.equal(at.rig.boxes[0].machine, "build box");
    assert.deepEqual(at.rig.phases.map((line) => line.phase), ["writing", "placed", "deleting", "done"]);
  });

  it("keeps a machine cut source that changed while it was copied", async (t) => {
    const at = await machinePasteWorld(t, made);
    fs.writeFileSync(at.onMachine("busy.md"), "before");
    await at.call({ op: "clip", root: at.machineRoot, rel: "busy.md", mode: "cut" });
    at.rig.onPhase = async (line) => {
      if (line.phase === "placed") fs.writeFileSync(at.onMachine("busy.md"), "edited after the copy");
    };
    const answer = await at.call({ op: "paste", root: ID_B, toDir: "" });
    assert.deepEqual(answer, { ok: true, pasted: true, rel: "busy.md", kept: ["busy.md"] });
    assert.equal(fs.readFileSync(at.onMachine("busy.md"), "utf8"), "edited after the copy");
    assert.equal(at.rig.read(ID_B, "busy.md"), "before");
  });

  it("moves a local cut source to the Trash once it is on the machine", async (t) => {
    const at = await machinePasteWorld(t, made);
    at.rig.write(ID_A, "go.md", "go");
    await at.call({ op: "clip", root: ID_A, rel: "go.md", mode: "cut" });
    const answer = await at.call({ op: "paste", root: at.machineRoot, toDir: "" });
    assert.deepEqual(answer, { ok: true, pasted: true, rel: "go.md", kept: [] });
    assert.equal(fs.readFileSync(at.onMachine("go.md"), "utf8"), "go");
    assert.equal(at.rig.has(ID_A, "go.md"), false);
    assert.equal(at.rig.boxes[0].machine, undefined);
  });

  it("lets a read-only machine folder be copied from, never cut from or pasted into", async (t) => {
    const at = await machinePasteWorld(t, made, { readOnly: true });
    fs.writeFileSync(at.onMachine("ro.md"), "ro");
    at.rig.write(ID_A, "in.md", "in");
    await at.call({ op: "clip", root: at.machineRoot, rel: "ro.md", mode: "copy" });
    assert.equal((await at.call({ op: "paste", root: ID_B, toDir: "" })).pasted, true);
    await at.call({ op: "clip", root: at.machineRoot, rel: "ro.md", mode: "cut" });
    assert.deepEqual(await at.call({ op: "paste", root: ID_B, toDir: "x" }), { error: "ReadOnly" });
    await at.call({ op: "clip", root: ID_A, rel: "in.md", mode: "copy" });
    assert.deepEqual(await at.call({ op: "paste", root: at.machineRoot, toDir: "" }), { error: "ReadOnly" });
    assert.equal(fs.existsSync(at.onMachine("ro.md")), true);
    assert.equal(fs.existsSync(at.onMachine("in.md")), false);
    assert.equal(at.rig.boxes.length, 1);
  });

  it("refuses before the box when the machine is not connected", async (t) => {
    const at = await machinePasteWorld(t, made);
    at.rig.write(ID_A, "late.md", "late");
    await at.call({ op: "clip", root: ID_A, rel: "late.md", mode: "copy" });
    at.link.status = "offline";
    assert.deepEqual(await at.call({ op: "paste", root: at.machineRoot, toDir: "" }), { error: "Interrupted" });
    assert.equal(at.rig.boxes.length, 0);
  });

  it("#233 names the end a paste across lost: the machine entry, or the folder it was going to", async (t) => {
    const at = await machinePasteWorld(t, made);
    fs.writeFileSync(at.onMachine("gone.md"), "soon gone");
    assert.deepEqual(await at.call({ op: "clip", root: at.machineRoot, rel: "gone.md", mode: "copy" }), { ok: true });
    fs.rmSync(at.onMachine("gone.md"));
    assert.deepEqual(await at.call({ op: "paste", root: ID_B, toDir: "" }), { error: "NotFound", why: "source-gone" });
    at.rig.write(ID_A, "x.md", "here");
    assert.deepEqual(await at.call({ op: "clip", root: ID_A, rel: "x.md", mode: "copy" }), { ok: true });
    assert.deepEqual(await at.call({ op: "paste", root: at.machineRoot, toDir: "missing" }), { error: "NotFound", why: "target-gone" });
    assert.deepEqual(at.rig.boxes, []);
  });

  it("duplicates a machine file beside itself", async (t) => {
    const at = await machinePasteWorld(t, made);
    fs.writeFileSync(at.onMachine("twin.md"), "twin");
    const answer = await at.call({ op: "duplicate", root: at.machineRoot, rel: "twin.md" });
    assert.equal(answer.rel, "twin copy.md");
    assert.equal(fs.readFileSync(at.onMachine("twin copy.md"), "utf8"), "twin");
  });
});
