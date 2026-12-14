"use strict";
// A machine folder's Allow edits, save and new folder through the files host's fs API, over a link
// whose client is OpenSSH's own sftp-server behind a bending proxy (groot ruling machines-writes MW5,
// MW6, MW13, MW17, MW18). Each test names the condition whose "done when" it is.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const { startProxied, sftpServerSkipReason, reply, u32 } = require("./support/fake-sftp-server.js");
const { trustedAbove } = require("./support/trusted-above.js");
const { MACHINE, setup } = require("./support/machine-fs-world.js");

const load = (name) => import(pathToFileURL(path.join(__dirname, "..", "native", name)).href);
const skip = sftpServerSkipReason() ?? false;
const CREATE = { expect: null, create: true, overwrite: false };

// A ready link over a real sftp-server rooted at a fresh temp folder; `notes` is the shown folder.
async function world(t, { onRequest, edits = true, sensitive = true } = {}) {
  const { createSftpClient } = await load("sftpClient.mjs");
  const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "asap-machine-edits-")));
  const served = startProxied(createSftpClient, { cwd: base, onRequest });
  t.after(() => { served.stop(); fs.rmSync(base, { recursive: true, force: true }); });
  await served.client.ready;
  const notes = path.join(base, "notes");
  fs.mkdirSync(notes);
  fs.chmodSync(notes, 0o755);
  const client = trustedAbove(served.client, base);
  const link = { runs: 0, status: "ready", before: null };
  link.state = () => ({ state: link.status, route: null });
  link.run = async (task) => { link.runs += 1; await link.before?.(); return task(client); };
  const at = await setup(t, { link, edits, sensitive });
  const { id: root } = await at.store.add({ machine: MACHINE, path: notes, label: "~/notes" });
  const session = await at.hello(MACHINE);
  const ask = async (body) => (await at.answer({ session, root, ...body })).body;
  const grants = async () => (await at.answer({ session, op: "roots" })).body.roots.map((shown) => shown.allowEdits);
  const save = (rel, text, options = CREATE) => ask({ op: "write", rel, data: Buffer.from(text).toString("base64"), offset: 0, total: Buffer.byteLength(text), ...options });
  return { ...at, base, notes, root, session, ask, grants, save, link, requests: served.requests };
}

// MS23: nothing a session saw — answers, events, boxes — carries the remote folder, the user or the host.
function assertNoLeak(at) {
  at.events(at.session);
  const text = JSON.stringify([at.seen, at.boxes]);
  assert.equal(text.includes(at.base), false);
  assert.equal(text.includes(os.userInfo().username), false);
  assert.equal(text.includes(os.hostname()), false);
}

const asPosixRename = (req) => {
  if (req.op !== "rename") return undefined;
  const ext = Buffer.from("posix-rename@openssh.com");
  const body = Buffer.concat([Buffer.from([200]), u32(req.id), u32(ext.length), ext, u32(req.arg.length), req.arg, req.rest]);
  return { replace: Buffer.concat([u32(body.length), body]) };
};

test("MW18: Allow edits asks main's box with the folder and machine as the page shows them, and roots reports the grant", { skip }, async (t) => {
  const at = await world(t);
  assert.deepEqual(await at.grants(), [false]);
  assert.deepEqual(await at.ask({ op: "allowEdits" }), { ok: true, allowEdits: true });
  assert.deepEqual(at.boxes, [{ kind: "edits", label: "~/notes", machine: "build box" }]);
  assert.deepEqual(await at.grants(), [true]);
  assert.equal(at.store.find(at.root).allowEdits, true, "the grant is kept in the sealed store");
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
  assert.equal(at.store.find(at.root).allowEdits, false);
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

test("MW6: a group-writable shown folder is refused at Allow edits and on a kept grant's write", { skip }, async (t) => {
  const at = await world(t);
  fs.chmodSync(at.notes, 0o775);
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
  fs.chmodSync(at.notes, 0o775);
  assert.deepEqual(await at.save("b.md", "x"), { error: "PermissionDenied", why: "shared-path" });
  fs.chmodSync(at.notes, 0o755);
  const whys = at.seen.flat().map((answer) => answer?.body?.why ?? answer?.why).filter(Boolean);
  assert.deepEqual(whys, ["git", "name", "shared-path"]);
  for (const why of whys) assert.ok(Object.hasOwn(MACHINE_WHY, why));
  assertNoLeak(at);
});
