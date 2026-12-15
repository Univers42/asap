"use strict";
// A machine folder takes edits from the moment it is shown, unless its server cannot be written
// safely (groot ruling machines-writes amendment 1, MW37-MW39, MW41). Real sftp-server behind the
// bending proxy; each test names the condition whose "done when" it is.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { sftpServerSkipReason } = require("./support/fake-sftp-server.js");
const { CREATE, world, assertNoLeak, asPosixRename } = require("./support/machine-edits-world.js");
const { MACHINE } = require("./support/machine-fs-world.js");

const skip = sftpServerSkipReason() ?? false;

// Shows `rel` (made at `mode`) through addRoot and answers its roots row and its stored record.
async function shownFresh(at, rel, mode = 0o755) {
  fs.mkdirSync(path.join(at.base, rel));
  fs.chmodSync(path.join(at.base, rel), mode);
  const added = (await at.answer({ session: at.session, op: "addRoot", rel })).body;
  assert.equal(added.ok, true, JSON.stringify(added));
  const row = (await at.shown()).find((root) => root.id === added.root.id);
  return { id: added.root.id, row, record: at.store.find(added.root.id) };
}

test("MW37: a folder on a server that writes safely is shown with edits on, and saves with no Allow edits box", { skip }, async (t) => {
  const at = await world(t);
  const { id, row, record } = await shownFresh(at, "fresh");
  assert.deepEqual(row, { id, label: "~/fresh", missing: false, allowEdits: true });
  assert.equal(record.readOnly, undefined);
  assert.deepEqual(at.asked, [{ label: "~/fresh", machine: "build box" }]);
  const saved = await at.answer({ session: at.session, root: id, op: "write", rel: "a.md", data: Buffer.from("hi").toString("base64"), offset: 0, total: 2, ...CREATE });
  assert.deepEqual(saved.body, { ok: true, saved: 2 });
  assert.equal(fs.readFileSync(path.join(at.base, "fresh", "a.md"), "utf8"), "hi");
  assert.deepEqual(at.boxes, [], "no Allow edits box");
  assertNoLeak(at);
});

for (const [name, options, mode, why] of [
  ["an internal-sftp -R server", { serverReadOnly: true }, 0o755, "server-read-only"],
  ["a world-writable folder (MW6)", {}, 0o777, "shared-path"],
  ["a server whose RENAME replaces (MW13)", { onRequest: asPosixRename }, 0o755, "unsafe-rename"],
]) {
  test(`MW37: ${name} is still shown, read-only with its why, and never takes a save`, { skip }, async (t) => {
    const at = await world(t, options);
    const { id, row, record } = await shownFresh(at, "fresh", mode);
    assert.deepEqual(row, { id, label: "~/fresh", missing: false, allowEdits: false, why });
    assert.equal(record.readOnly, true);
    assert.equal(record.why, why);
    assert.deepEqual(at.asked, [{ label: "~/fresh", machine: "build box", readOnly: true }]);
    const saved = await at.answer({ session: at.session, root: id, op: "write", rel: "a.md", data: Buffer.from("hi").toString("base64"), offset: 0, total: 2, ...CREATE });
    assert.deepEqual(saved.body, { error: "ReadOnly" });
    fs.chmodSync(path.join(at.base, "fresh"), 0o755);
    assert.deepEqual(fs.readdirSync(path.join(at.base, "fresh")), []);
    assertNoLeak(at);
  });
}

test("MW38: Make read-only holds a machine folder with no box, tells every session, and refuses a save staged before it", { skip }, async (t) => {
  const at = await world(t, { readOnly: false });
  assert.deepEqual(await at.grants(), [true]);
  assert.deepEqual(await at.ask({ op: "allowEdits" }), { ok: true, allowEdits: true }, "MW39: already on answers with no box");
  const half = await at.ask({ op: "write", rel: "a.md", data: Buffer.from("hel").toString("base64"), offset: 0, total: 6, ...CREATE });
  assert.deepEqual(half, { ok: true, received: 3 });
  const other = await at.hello(MACHINE);
  at.events(other);
  assert.deepEqual(await at.ask({ op: "makeReadOnly" }), { ok: true, allowEdits: false });
  assert.deepEqual(at.boxes, [], "no box");
  assert.deepEqual(at.events(other).map((event) => event.op), ["roots"]);
  assert.deepEqual(await at.grants(), [false]);
  assert.equal(at.store.find(at.root).readOnly, true);
  const done = await at.ask({ op: "write", rel: "a.md", data: Buffer.from("lo!").toString("base64"), offset: 3, total: 6, ...CREATE });
  assert.deepEqual(done, { error: "ReadOnly" });
  assert.deepEqual(fs.readdirSync(at.notes), []);
});

test("MW39: Allow edits lifts Make read-only only through main's box; a no keeps it read-only", { skip }, async (t) => {
  const at = await world(t, { readOnly: false, edits: false });
  await at.ask({ op: "makeReadOnly" });
  assert.deepEqual(await at.ask({ op: "allowEdits" }), { ok: true, allowEdits: false });
  assert.deepEqual(at.boxes, [{ kind: "edits", label: "~/notes", machine: "build box" }]);
  assert.deepEqual(await at.grants(), [false]);
});

test("MW41: a folder removed and shown again takes edits again", { skip }, async (t) => {
  const at = await world(t);
  assert.deepEqual(await at.grants(), [false]);
  assert.deepEqual(await at.ask({ op: "removeRoot" }), { ok: true });
  const again = (await at.answer({ session: at.session, op: "addRoot", rel: "notes" })).body;
  assert.equal(again.ok, true, JSON.stringify(again));
  assert.deepEqual(await at.grants(), [true]);
});
