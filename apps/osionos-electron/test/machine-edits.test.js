"use strict";
// A machine folder's Allow edits, save and new folder through the files host's fs API, over a link
// whose client is OpenSSH's own sftp-server behind a bending proxy (groot ruling machines-writes MW5,
// MW6, MW13, MW17, MW18). Each test names the condition whose "done when" it is.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const { sftpServerSkipReason, reply } = require("./support/fake-sftp-server.js");
const { CREATE, world, assertNoLeak, asPosixRename } = require("./support/machine-edits-world.js");
const { MACHINE } = require("./support/machine-fs-world.js");

const load = (name) => import(pathToFileURL(path.join(__dirname, "..", "native", name)).href);
const skip = sftpServerSkipReason() ?? false;

test("MW18: Allow edits asks main's box with the folder and machine as the page shows them, and roots reports the grant", { skip }, async (t) => {
  const at = await world(t);
  assert.deepEqual(await at.grants(), [false]);
  assert.deepEqual(await at.ask({ op: "allowEdits" }), { ok: true, allowEdits: true });
  assert.deepEqual(at.boxes, [{ kind: "edits", label: "~/notes", machine: "build box" }]);
  assert.deepEqual(await at.grants(), [true]);
  assert.equal(at.store.find(at.root).readOnly, undefined, "the grant is kept in the sealed store");
  assert.deepEqual(await at.ask({ op: "allowEdits" }), { ok: true, allowEdits: true });
  assert.equal(at.boxes.length, 1, "a granted folder is never asked again");
});

test("MW18: a declined box leaves the folder read-only, and every write on it answers ReadOnly without a request", { skip }, async (t) => {
  const at = await world(t, { edits: false });
  assert.deepEqual(await at.ask({ op: "allowEdits" }), { ok: true, allowEdits: false });
  const runs = at.link.runs;
  assert.deepEqual(await at.save("a.md", "hi"), { error: "ReadOnly" });
  assert.deepEqual(await at.ask({ op: "mkdir", rel: "x" }), { error: "ReadOnly" });
  assert.equal(at.link.runs, runs);
  assert.deepEqual(fs.readdirSync(at.notes), []);
});

test("MW18: a grant revoked between the box and the commit answers ReadOnly and writes nothing", { skip }, async (t) => {
  const at = await world(t);
  assert.equal((await at.ask({ op: "allowEdits" })).allowEdits, true);
  const half = await at.ask({ op: "write", rel: "a.md", data: Buffer.from("hel").toString("base64"), offset: 0, total: 6, ...CREATE });
  assert.deepEqual(half, { ok: true, received: 3 });
  at.link.before = () => at.store.setAllowEdits(at.root, false);
  const done = await at.ask({ op: "write", rel: "a.md", data: Buffer.from("lo!").toString("base64"), offset: 3, total: 6, ...CREATE });
  assert.deepEqual(done, { error: "ReadOnly" });
  assert.deepEqual(fs.readdirSync(at.notes), []);
});

test("MW7/MW18: a granted folder takes a staged save and a new folder at 0o755", { skip }, async (t) => {
  const at = await world(t);
  await at.ask({ op: "allowEdits" });
  assert.deepEqual(await at.ask({ op: "write", rel: "a.md", data: Buffer.from("hel").toString("base64"), offset: 0, total: 6, ...CREATE }), { ok: true, received: 3 });
  assert.deepEqual(await at.ask({ op: "write", rel: "a.md", data: Buffer.from("lo!").toString("base64"), offset: 3, total: 6, ...CREATE }), { ok: true, saved: 6 });
  assert.equal(fs.readFileSync(path.join(at.notes, "a.md"), "utf8"), "hello!");
  assert.deepEqual(await at.ask({ op: "mkdir", rel: "sub" }), { ok: true });
  assert.equal(fs.statSync(path.join(at.notes, "sub")).mode & 0o777, 0o755);
  assert.deepEqual(await at.save("a.md", "again"), { error: "AlreadyExists" }, "a create never replaces");
});

test("MW13: a server whose RENAME replaces is refused at Allow edits with no box", { skip }, async (t) => {
  const at = await world(t, { onRequest: asPosixRename });
  assert.deepEqual(await at.ask({ op: "allowEdits" }), { error: "ReadOnly", why: "unsafe-rename" });
  assert.deepEqual(at.boxes, []);
  assert.equal(at.store.find(at.root).readOnly, true);
  assert.deepEqual(fs.readdirSync(at.notes), []);
});

test("MW13: a grant kept from an earlier run is re-tested on the link's first write", { skip }, async (t) => {
  const at = await world(t, { onRequest: asPosixRename });
  await at.store.setAllowEdits(at.root, true);
  assert.deepEqual(await at.save("a.md", "hi"), { error: "ReadOnly", why: "unsafe-rename" });
  assert.deepEqual(await at.ask({ op: "mkdir", rel: "x" }), { error: "ReadOnly", why: "unsafe-rename" });
  assert.deepEqual(fs.readdirSync(at.notes), []);
});

test("MW5: a server that refuses our temp leaves the folder read-only with a fixed line", { skip }, async (t) => {
  const at = await world(t, { onRequest: (req) => (req.op === "open" ? { answer: reply.status(req.id, 3) } : undefined) });
  assert.deepEqual(await at.ask({ op: "allowEdits" }), { error: "ReadOnly", why: "server-read-only" });
  assert.deepEqual(at.boxes, []);
});

test("MW6: a world-writable shown folder is refused at Allow edits and on a kept grant's write", { skip }, async (t) => {
  const at = await world(t);
  fs.chmodSync(at.notes, 0o777);
  assert.deepEqual(await at.ask({ op: "allowEdits" }), { error: "PermissionDenied", why: "shared-path" });
  assert.deepEqual(at.boxes, []);
  await at.store.setAllowEdits(at.root, true);
  assert.deepEqual(await at.save("a.md", "hi"), { error: "PermissionDenied", why: "shared-path" });
  fs.chmodSync(at.notes, 0o755);
  assert.deepEqual(fs.readdirSync(at.notes), []);
});

test("MW17: a sensitive name asks main's box once per session, worded with the machine; a no refuses", { skip }, async (t) => {
  const at = await world(t, { sensitive: false });
  await at.ask({ op: "allowEdits" });
  assert.deepEqual(await at.save(".envrc", "x"), { error: "PermissionDenied" });
  assert.deepEqual(await at.ask({ op: "mkdir", rel: ".vscode" }), { error: "PermissionDenied" });
  assert.deepEqual(at.boxes.slice(1), [
    { kind: "sensitive", label: "~/notes", machine: "build box", name: ".envrc" },
    { kind: "sensitive", label: "~/notes", machine: "build box", name: ".vscode", folder: true },
  ]);
  assert.deepEqual(fs.readdirSync(at.notes), []);
});

test("MW17: a yes covers the pattern for the rest of the session", { skip }, async (t) => {
  const at = await world(t);
  await at.ask({ op: "allowEdits" });
  assert.deepEqual(await at.save(".envrc", "x"), { ok: true, saved: 1 });
  assert.deepEqual(await at.save(".envrc", "y", { expect: require("node:crypto").createHash("sha256").update("x").digest("hex"), create: false, overwrite: true }), { ok: true, saved: 1 });
  assert.equal(at.boxes.filter((box) => box.kind === "sensitive").length, 1);
});

test("MW17: a machine folder asks about a shell start file, .ssh and bin as it does locally", { skip }, async (t) => {
  const at = await world(t, { sensitive: false });
  await at.store.setAllowEdits(at.root, true); // granted in the store, so the three boxes are all MW17's (MS47 allows 3 per 10 s)
  assert.deepEqual(await at.save(".bashrc", "x"), { error: "PermissionDenied" });
  assert.deepEqual(await at.ask({ op: "mkdir", rel: ".ssh" }), { error: "PermissionDenied" });
  assert.deepEqual(await at.ask({ op: "mkdir", rel: "bin" }), { error: "PermissionDenied" });
  assert.deepEqual(at.boxes.map((box) => box.name), [".bashrc", ".ssh", "bin"]);
  assert.deepEqual(fs.readdirSync(at.notes), []);
});

test("MS23: no answer or event names the remote path, its user or its host", { skip }, async (t) => {
  const at = await world(t, { onRequest: asPosixRename });
  await at.ask({ op: "allowEdits" });
  await at.store.setAllowEdits(at.root, true);
  await at.save("a.md", "hi");
  await at.ask({ op: "mkdir", rel: "x" });
  assertNoLeak(at);
});

test("MS23: every write answer and every why names no remote path, user or host, and each why is the contract's", { skip }, async (t) => {
  const { MACHINE_WHY } = await load("remoteTrust.mjs");
  const at = await world(t);
  assert.deepEqual(await at.ask({ op: "allowEdits" }), { ok: true, allowEdits: true });
  assert.deepEqual(await at.save("a.md", "hi"), { ok: true, saved: 2 });
  assert.deepEqual(await at.ask({ op: "mkdir", rel: "x" }), { ok: true });
  assert.deepEqual(await at.save(".git/config", "x"), { error: "PermissionDenied", why: "git" });
  assert.deepEqual(await at.save("a\ud800.md", "x"), { error: "Unsupported", why: "name" });
  fs.chmodSync(at.notes, 0o777);
  assert.deepEqual(await at.save("b.md", "x"), { error: "PermissionDenied", why: "shared-path" });
  fs.chmodSync(at.notes, 0o755);
  const whys = at.seen.flat().map((answer) => answer?.body?.why ?? answer?.why).filter(Boolean);
  assert.deepEqual(whys, ["git", "name", "shared-path"]);
  for (const why of whys) assert.ok(Object.hasOwn(MACHINE_WHY, why));
  assertNoLeak(at);
});

test("#242: a landed save tells the live previews its machine and path; a refused one tells nothing", { skip }, async (t) => {
  const told = [];
  const at = await world(t, { host: { previewSaved: (saved) => told.push(saved) } });
  await at.ask({ op: "allowEdits" });
  assert.deepEqual(await at.save("a.md", "hi"), { ok: true, saved: 2 });
  assert.deepEqual(await at.save("a.md", "again"), { error: "AlreadyExists" });
  assert.deepEqual(told, [{ machine: MACHINE, path: path.posix.join(at.notes, "a.md") }]);
});
