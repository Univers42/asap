"use strict";
// A machine folder's rename and move through the files host's fs API (groot ruling machines-writes
// MW10, MW17, MW18, MW19; WRITES-CONTRACT rename, move), over OpenSSH's own sftp-server.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { createHash } = require("node:crypto");
const { sftpServerSkipReason } = require("./support/fake-sftp-server.js");
const { world, assertNoLeak } = require("./support/machine-edits-world.js");

const skip = sftpServerSkipReason() ?? false;
const sha = (text) => createHash("sha256").update(text).digest("hex");

async function granted(t, options) {
  const at = await world(t, options);
  await at.store.setAllowEdits(at.root, true);
  return at;
}

test("contract rename/move: a granted folder answers the new rel, and no machine root reaches local fs code", { skip }, async (t) => {
  const at = await granted(t);
  await at.save("a.md", "a");
  await at.ask({ op: "mkdir", rel: "sub" });
  assert.deepEqual(await at.ask({ op: "rename", rel: "a.md", to: "b.md", overwrite: false }), { ok: true, rel: "b.md" });
  assert.deepEqual(await at.ask({ op: "move", rel: "b.md", toDir: "sub" }), { ok: true, rel: "sub/b.md" });
  assert.deepEqual(await at.ask({ op: "move", rel: "sub", toDir: "" }), { error: "AlreadyExists" });
  assert.equal(fs.readFileSync(path.join(at.notes, "sub/b.md"), "utf8"), "a");
  assert.deepEqual(at.resolved, []);
});

test("MW18: without the grant a rename or move answers ReadOnly and never reaches the link", { skip }, async (t) => {
  const at = await world(t);
  fs.writeFileSync(path.join(at.notes, "a.md"), "a");
  const runs = at.link.runs;
  assert.deepEqual(await at.ask({ op: "rename", rel: "a.md", to: "b.md", overwrite: false }), { error: "ReadOnly" });
  assert.deepEqual(await at.ask({ op: "move", rel: "a.md", toDir: "" }), { error: "ReadOnly" });
  assert.equal(at.link.runs, runs);
  assert.equal(fs.existsSync(path.join(at.notes, "a.md")), true);
});

test("MW19: a save from a tab left on the old name after a rename answers NotFound and never re-creates it", { skip }, async (t) => {
  const at = await granted(t);
  await at.save("a.md", "one");
  assert.deepEqual(await at.ask({ op: "rename", rel: "a.md", to: "b.md", overwrite: false }), { ok: true, rel: "b.md" });
  assert.deepEqual(await at.save("a.md", "two", { expect: sha("one"), create: false, overwrite: true }), { error: "NotFound" });
  assert.deepEqual(fs.readdirSync(at.notes), ["b.md"]);
  assert.equal(fs.readFileSync(path.join(at.notes, "b.md"), "utf8"), "one");
});

test("contract: taken, overwrite, another folder, into itself and named refusals answer the closed set", { skip }, async (t) => {
  const at = await granted(t);
  await at.save("a.md", "a");
  await at.save("b.md", "b");
  await at.ask({ op: "mkdir", rel: "box" });
  fs.mkdirSync(path.join(at.notes, "repo/.git"), { recursive: true });
  fs.chmodSync(path.join(at.notes, "repo"), 0o755);
  assert.deepEqual(await at.ask({ op: "rename", rel: "a.md", to: "b.md", overwrite: false }), { error: "AlreadyExists" });
  assert.deepEqual(await at.ask({ op: "rename", rel: "a.md", to: "c.md", overwrite: true }), { error: "Unsupported" });
  assert.deepEqual(await at.ask({ op: "rename", rel: "a.md", to: "box/a.md", overwrite: false }), { error: "Unsupported" });
  assert.deepEqual(await at.ask({ op: "move", rel: "box", toDir: "box" }), { error: "Unsupported" });
  assert.deepEqual(await at.ask({ op: "rename", rel: "a.md", to: "a\ud800.md", overwrite: false }), { error: "Unsupported", why: "name" });
  assert.deepEqual(await at.ask({ op: "move", rel: "repo", toDir: "box" }), { error: "PermissionDenied", why: "git" });
  assert.deepEqual(await at.ask({ op: "rename", rel: "gone.md", to: "c.md", overwrite: false }), { error: "NotFound" });
  assert.deepEqual(fs.readdirSync(at.notes).sort(), ["a.md", "b.md", "box", "repo"]);
  assertNoLeak(at);
});

test("MW17: a rename or move with a sensitive end asks main's box naming both ends; a no refuses", { skip }, async (t) => {
  const at = await granted(t, { sensitive: false });
  await at.save("notes.md", "x");
  fs.mkdirSync(path.join(at.notes, "bin"));
  fs.chmodSync(path.join(at.notes, "bin"), 0o755);
  assert.deepEqual(await at.ask({ op: "rename", rel: "notes.md", to: ".envrc", overwrite: false }), { error: "PermissionDenied" });
  assert.deepEqual(await at.ask({ op: "move", rel: "notes.md", toDir: "bin" }), { error: "PermissionDenied" });
  assert.deepEqual(at.boxes, [
    { kind: "sensitive", label: "~/notes", machine: "build box", name: "notes.md", newName: ".envrc" },
    { kind: "sensitive", label: "~/notes", machine: "build box", name: "notes.md", into: "bin" },
  ]);
  assert.deepEqual(fs.readdirSync(at.notes).sort(), ["bin", "notes.md"]);
  assertNoLeak(at);
});

test("contract Conflict: an entry swapped for another kind between the plan and the commit is not moved", { skip }, async (t) => {
  const at = await granted(t);
  await at.save("a.md", "a");
  const plannedAt = at.link.runs + 1;
  at.link.before = async () => {
    if (at.link.runs !== plannedAt + 1) return;
    fs.rmSync(path.join(at.notes, "a.md"));
    fs.mkdirSync(path.join(at.notes, "a.md"), { mode: 0o755 });
  };
  assert.deepEqual(await at.ask({ op: "rename", rel: "a.md", to: "b.md", overwrite: false }), { error: "Conflict" });
  assert.equal(fs.statSync(path.join(at.notes, "a.md")).isDirectory(), true);
  assert.equal(fs.existsSync(path.join(at.notes, "b.md")), false);
});
