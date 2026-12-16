"use strict";
// Make writable… on a machine (ruling R261 on asap #261), against OpenSSH's own sftp-server: only the owner
// bit of a file of ours, behind main's box, through a handle checked by FSTAT.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { sftpServerSkipReason } = require("./support/fake-sftp-server.js");
const { world } = require("./support/machine-edits-world.js");

const skip = sftpServerSkipReason() ?? false;
const mode = (at) => fs.statSync(at).mode & 0o7777;

async function granted(t, options) {
  const at = await world(t, options);
  assert.deepEqual(await at.ask({ op: "allowEdits" }), { ok: true, allowEdits: true });
  const file = path.join(at.notes, "a.md");
  fs.writeFileSync(file, "x");
  fs.chmodSync(file, 0o444);
  return { at, file };
}
const setstats = (at) => at.requests.filter((req) => req.op === "fsetstat").length;

test("R261 a 0444 file of ours is offered, asks once and becomes 0644; the save then lands", { skip }, async (t) => {
  const { at, file } = await granted(t);
  assert.deepEqual(await at.ask({ op: "unlockable", rel: "a.md" }), { ok: true, unlockable: true });
  assert.deepEqual(await at.ask({ op: "makeFileWritable", rel: "a.md" }), { ok: true, readOnly: false });
  assert.equal(mode(file), 0o644);
  assert.deepEqual(at.boxes.filter((box) => box.kind === "writable"), [{ kind: "writable", label: "~/notes on build box", name: "a.md" }]);
  assert.deepEqual(await at.ask({ op: "unlockable", rel: "a.md" }), { ok: true, unlockable: false });
  const expect = require("node:crypto").createHash("sha256").update("x").digest("hex");
  assert.deepEqual(await at.save("a.md", "saved", { expect, create: false, overwrite: true }), { ok: true, saved: 5 });
  assert.equal(fs.readFileSync(file, "utf8"), "saved");
});

test("R261 Cancel sends no FSETSTAT and leaves the mode", { skip }, async (t) => {
  const { at, file } = await granted(t, { writable: false });
  assert.deepEqual(await at.ask({ op: "makeFileWritable", rel: "a.md" }), { ok: true, changed: false });
  assert.equal(mode(file), 0o444);
  assert.equal(setstats(at), 0);
});

test("R261 refuses a setuid file, a folder, .git and a folder whose edits are off", { skip }, async (t) => {
  const { at, file } = await granted(t);
  fs.chmodSync(file, 0o4555);
  assert.deepEqual(await at.ask({ op: "unlockable", rel: "a.md" }), { ok: true, unlockable: false });
  assert.equal((await at.ask({ op: "makeFileWritable", rel: "a.md" })).error, "PermissionDenied");
  fs.mkdirSync(path.join(at.notes, "dir"), { mode: 0o555 });
  assert.deepEqual(await at.ask({ op: "unlockable", rel: "dir" }), { ok: true, unlockable: false });
  fs.mkdirSync(path.join(at.notes, ".git"));
  fs.writeFileSync(path.join(at.notes, ".git", "config"), "x", { mode: 0o444 });
  assert.deepEqual(await at.ask({ op: "unlockable", rel: ".git/config" }), { ok: true, unlockable: false });
  assert.equal(setstats(at), 0);
  assert.equal(mode(file), 0o4555);
  fs.chmodSync(path.join(at.notes, "dir"), 0o755);
});

test("R261 a file replaced while the box is up answers Conflict and is left alone", { skip }, async (t) => {
  let file;
  const swap = () => {
    fs.rmSync(file);
    fs.writeFileSync(file, "other", { mode: 0o400 });
    return true;
  };
  const made = await granted(t, { writable: swap });
  const { at } = made;
  ({ file } = made);
  assert.deepEqual(await at.ask({ op: "makeFileWritable", rel: "a.md" }), { error: "Conflict" });
  assert.equal(mode(file), 0o400);
  assert.equal(setstats(at), 0);
});

// No account here can make another uid's file over a real server without root, so the plan meets the
// file's attributes as an LSTAT would return them.
test("R261 a read-only file of another uid is refused before any box", async () => {
  const { planWritable } = await import("../native/remoteMakeWritable.mjs");
  const lstat = (uid) => ({ realpath: async (at) => at, inspect: async () => ({ kind: "file", uid, gid: 20, mode: 0o444 }) });
  const record = { path: "/home/me/notes" };
  assert.deepEqual(await planWritable(lstat(1000), record, "a.md", 1000), { path: "/home/me/notes/a.md", node: { kind: "file", uid: 1000, gid: 20, mode: 0o444 } });
  await assert.rejects(planWritable(lstat(1001), record, "a.md", 1000), (error) => error.wireCode === "PermissionDenied");
});
