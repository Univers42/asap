"use strict";
// A machine folder's delete through the files host's fs API (groot ruling machines-writes MW6, MW15,
// MW18; WRITES-CONTRACT delete), over OpenSSH's own sftp-server.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { sftpServerSkipReason } = require("./support/fake-sftp-server.js");
const { writeNonUtf8Name, nonUtf8SkipReason } = require("./support/non-utf8-name.js");
const { world, assertNoLeak } = require("./support/machine-edits-world.js");

const skip = sftpServerSkipReason() ?? false;

async function granted(t, options) {
  const at = await world(t, options);
  await at.store.setAllowEdits(at.root, true);
  return at;
}
const deleteBoxes = (at) => at.boxes.filter((box) => box.kind === "delete");
function tree(at, layout) {
  for (const [rel, text] of Object.entries(layout)) {
    const file = path.join(at.notes, rel);
    fs.mkdirSync(text === null ? file : path.dirname(file), { recursive: true });
    if (text !== null) fs.writeFileSync(file, text);
  }
  const dirs = (dir) => fs.readdirSync(dir, { withFileTypes: true }).filter((entry) => entry.isDirectory() && !entry.isSymbolicLink());
  const walk = (dir) => { fs.chmodSync(dir, 0o755); dirs(dir).forEach((entry) => walk(path.join(dir, entry.name))); };
  walk(at.notes);
}

test("MW15 count text: the box names the folder, the machine and the exact counts; a yes deletes it", { skip }, async (t) => {
  const at = await granted(t);
  tree(at, { "box/a.md": "a", "box/inner/b.md": "b", "box/inner/c.md": "c" });
  assert.deepEqual(await at.ask({ op: "delete", rel: "box", recursive: true }), { ok: true, deleted: true });
  assert.deepEqual(deleteBoxes(at), [{ kind: "delete", label: "~/notes", machine: "build box", name: "box", folder: true, files: 3, folders: 1, skipped: 0 }]);
  assert.equal(fs.existsSync(path.join(at.notes, "box")), false);
  assert.deepEqual(at.resolved, []);
  assertNoLeak(at);
});

test("contract delete: a declined box answers deleted:false with the tree intact; a folder needs recursive", { skip }, async (t) => {
  const at = await granted(t, { remove: false });
  tree(at, { "a.md": "a", "box/b.md": "b" });
  assert.deepEqual(await at.ask({ op: "delete", rel: "a.md", recursive: false }), { ok: true, deleted: false });
  assert.deepEqual(await at.ask({ op: "delete", rel: "box", recursive: false }), { error: "IsADirectory" });
  assert.deepEqual(await at.ask({ op: "delete", rel: "gone.md", recursive: false }), { error: "NotFound" });
  assert.equal(deleteBoxes(at).length, 1);
  assert.deepEqual(deleteBoxes(at)[0], { kind: "delete", label: "~/notes", machine: "build box", name: "a.md", folder: false, files: 0, folders: 0, skipped: 0 });
  assert.equal(fs.readFileSync(path.join(at.notes, "a.md"), "utf8"), "a");
});

test("MW18: without the grant a delete answers ReadOnly and never reaches the link", { skip }, async (t) => {
  const at = await world(t);
  tree(at, { "a.md": "a" });
  const runs = at.link.runs;
  assert.deepEqual(await at.ask({ op: "delete", rel: "a.md", recursive: false }), { error: "ReadOnly" });
  assert.equal(at.link.runs, runs);
  assert.equal(fs.existsSync(path.join(at.notes, "a.md")), true);
});

test("MW15 caps, git, MW6: a 5 001-entry tree, a folder holding .git and a shared folder are refused before the box", { skip }, async (t) => {
  const at = await granted(t);
  const layout = { "project/.git/HEAD": "x", "shared/open/x.md": "x" };
  for (let i = 0; i <= 5000; i += 1) layout[`full/${i}`] = "";
  tree(at, layout);
  fs.chmodSync(path.join(at.notes, "shared/open"), 0o777);
  assert.deepEqual(await at.ask({ op: "delete", rel: "full", recursive: true }), { error: "TooLarge", why: "too-large" });
  assert.deepEqual(await at.ask({ op: "delete", rel: "project", recursive: true }), { error: "PermissionDenied", why: "git" });
  assert.deepEqual(await at.ask({ op: "delete", rel: "shared", recursive: true }), { error: "PermissionDenied", why: "shared-path" });
  assert.deepEqual(deleteBoxes(at), []);
  assert.equal(fs.readdirSync(path.join(at.notes, "full")).length, 5001);
  assertNoLeak(at);
});

test("MW15, F7: a link to a folder outside is removed and what it leads to stays intact", { skip }, async (t) => {
  const at = await granted(t);
  tree(at, { "box/a.md": "a" });
  fs.mkdirSync(path.join(at.base, "outside"), { mode: 0o755 });
  fs.writeFileSync(path.join(at.base, "outside/keep.md"), "keep");
  fs.symlinkSync(path.join(at.base, "outside"), path.join(at.notes, "box/door"));
  fs.symlinkSync(path.join(at.base, "outside"), path.join(at.notes, "door"));
  assert.deepEqual(await at.ask({ op: "delete", rel: "door", recursive: false }), { ok: true, deleted: true });
  assert.deepEqual(await at.ask({ op: "delete", rel: "box", recursive: true }), { ok: true, deleted: true });
  assert.deepEqual(deleteBoxes(at).map((box) => [box.folder, box.files, box.folders]), [[false, 0, 0], [true, 2, 0]]);
  assert.equal(fs.readFileSync(path.join(at.base, "outside/keep.md"), "utf8"), "keep");
  assert.deepEqual(fs.readdirSync(at.notes), []);
});

test("MW15 identity: an entry swapped while the box was open answers Conflict, with how far the delete went", { skip }, async (t) => {
  const swap = (at) => () => {
    fs.rmSync(path.join(at.notes, "box/a.md"));
    fs.mkdirSync(path.join(at.notes, "box/a.md"), { mode: 0o755 });
    return true;
  };
  let at = null;
  at = await granted(t, { remove: (box) => swap(at)(box) });
  tree(at, { "box/a.md": "a", "box/inner/b.md": "b" });
  assert.deepEqual(await at.ask({ op: "delete", rel: "box", recursive: true }), { error: "Conflict", removed: 2, total: 4 });
  assert.equal(fs.statSync(path.join(at.notes, "box/a.md")).isDirectory(), true);
  assert.equal(fs.existsSync(path.join(at.notes, "box/inner")), false);
  assertNoLeak(at);
});

test("MW12: an entry whose name cannot be shown is counted in the box and left on the server", { skip: skip || nonUtf8SkipReason() }, async (t) => {
  const at = await granted(t);
  tree(at, { "box/ok.md": "ok", "box/odd": null });
  writeNonUtf8Name(path.join(at.notes, "box/odd"), [0x6e, 0xff]);
  const answer = await at.ask({ op: "delete", rel: "box", recursive: true });
  assert.deepEqual(answer, { error: "Unsupported", why: "name", removed: 1, total: 3 });
  assert.equal(deleteBoxes(at)[0].skipped, 1);
  assert.equal(fs.readdirSync(path.join(at.notes, "box/odd")).length, 1);
});
