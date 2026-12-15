"use strict";
// A machine folder's delete against OpenSSH's own sftp-server (groot ruling machines-writes MW6, MW12,
// MW15; WRITES-CONTRACT delete; findings F7). Each test names its condition.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const { startProxied, sftpServerSkipReason } = require("./support/fake-sftp-server.js");
const { writeNonUtf8Name, nonUtf8SkipReason } = require("./support/non-utf8-name.js");
const { trustedAbove } = require("./support/trusted-above.js");

const load = (name) => import(pathToFileURL(path.join(__dirname, "..", "native", name)).href);
const skip = sftpServerSkipReason() ?? false;
// Windows has no POSIX uid; every test that reads UID skips there with sftp-server.
const UID = process.getuid?.();

async function server(t) {
  const { createSftpClient } = await load("sftpClient.mjs");
  const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "asap-remote-delete-")));
  fs.chmodSync(base, 0o755);
  const link = startProxied(createSftpClient, { cwd: base });
  t.after(() => { link.stop(); fs.rmSync(base, { recursive: true, force: true }); });
  await link.client.ready;
  const at = (name) => path.join(base, name);
  // umask 0002 here: every level made is set to 0755, or MW6 rightly refuses it as shared-path.
  const dir = (name) => {
    fs.mkdirSync(at(name), { recursive: true });
    name.split("/").forEach((_, i, parts) => fs.chmodSync(at(parts.slice(0, i + 1).join("/")), 0o755));
  };
  const machine = { client: trustedAbove(link.client, base), root: base, uid: UID };
  return { ...link, base, at, dir, machine };
}
const failure = (promise) => promise.then(() => assert.fail("expected a refusal"), (error) => ({ error: error.wireCode, why: error.why }));
const changes = (requests) => requests.filter((req) => ["remove", "rmdir", "rename", "posix-rename"].includes(req.op)).map((req) => req.op);

// Plan, walk and delete on one client, as the session does over several link runs.
async function prepared(machine, request) {
  const { planDelete, walkOfDelete } = await load("remoteDelete.mjs");
  const plan = await planDelete(machine, { recursive: false, ...request });
  const walk = walkOfDelete(plan);
  while (!(await walk.step(machine.client)));
  return { plan, walk };
}
async function deleted(machine, request) {
  const { createDeletion } = await load("remoteDelete.mjs");
  const { plan, walk } = await prepared(machine, request);
  const deletion = createDeletion(plan, walk);
  while (!(await deletion.step(machine)));
  return { counts: walk.counts, removed: deletion.removed, total: deletion.total };
}

test("contract delete: a file is REMOVEd; a folder needs recursive:true, else IsADirectory", { skip }, async (t) => {
  const { machine, at, dir, requests } = await server(t);
  fs.writeFileSync(at("a.md"), "a");
  dir("box");
  assert.deepEqual(await deleted(machine, { rel: "a.md" }), { counts: { files: 0, folders: 0, skipped: 0 }, removed: 1, total: 1 });
  assert.equal(fs.existsSync(at("a.md")), false);
  assert.deepEqual(changes(requests), ["remove"]);
  assert.deepEqual(await failure(prepared(machine, { rel: "box" })), { error: "IsADirectory", why: undefined });
  assert.deepEqual(await failure(prepared(machine, { rel: "gone.md" })), { error: "NotFound", why: undefined });
  assert.equal(fs.existsSync(at("box")), true);
});

test("MW15: a folder's exact counts come from the walk, and its children go before it", { skip }, async (t) => {
  const { machine, at, dir, requests, base } = await server(t);
  dir("box/inner/deeper");
  fs.writeFileSync(at("box/one.md"), "1");
  fs.writeFileSync(at("box/inner/two.md"), "2");
  fs.writeFileSync(at("box/inner/deeper/three.md"), "3");
  const result = await deleted(machine, { rel: "box", recursive: true });
  assert.deepEqual(result, { counts: { files: 3, folders: 2, skipped: 0 }, removed: 6, total: 6 });
  assert.equal(fs.existsSync(at("box")), false);
  // Siblings come in the server's readdir order, which is the filesystem's (ext4 hashes names);
  // the contract is only that every entry goes before the folder holding it.
  const order = requests.filter((req) => ["remove", "rmdir"].includes(req.op)).map((req) => [req.op, path.relative(base, req.text)]);
  assert.deepEqual(order.map(([op, rel]) => `${op} ${rel}`).sort(), [
    "remove box/inner/deeper/three.md", "remove box/inner/two.md", "remove box/one.md",
    "rmdir box", "rmdir box/inner", "rmdir box/inner/deeper",
  ]);
  order.forEach(([, rel], i) => assert.equal(order.slice(i + 1).some(([, later]) => later.startsWith(`${rel}/`)), false, rel));
});

test("MW15, F7: a link to an outside folder is REMOVEd as a link, and what it leads to is never listed nor touched", { skip }, async (t) => {
  const { machine, at, dir, requests } = await server(t);
  dir("outside");
  fs.writeFileSync(at("outside/keep.md"), "keep");
  dir("box");
  fs.symlinkSync(at("outside"), at("box/door"));
  fs.symlinkSync(at("outside"), at("door"));
  assert.deepEqual((await deleted(machine, { rel: "door" })).removed, 1);
  assert.deepEqual(await deleted(machine, { rel: "box", recursive: true }), { counts: { files: 1, folders: 0, skipped: 0 }, removed: 2, total: 2 });
  assert.equal(fs.readFileSync(at("outside/keep.md"), "utf8"), "keep");
  assert.equal(requests.some((req) => (req.op === "opendir" || req.op === "remove") && String(req.path).includes("outside")), false);
});

test("MW15 caps: a 5 001-entry tree is refused before anything is removed", { skip }, async (t) => {
  const { WALK_LIMITS } = await load("remoteWalk.mjs");
  const { machine, at, dir, requests } = await server(t);
  dir("full");
  for (let i = 0; i < WALK_LIMITS.entries; i += 1) fs.writeFileSync(at(`full/${i}`), "");
  assert.deepEqual(await failure(prepared(machine, { rel: "full", recursive: true })), { error: "TooLarge", why: "too-large" });
  assert.deepEqual(changes(requests), []);
});

test("MW15 git, MW6: a folder holding .git, .git itself, or a folder others can write into is refused before any change", { skip }, async (t) => {
  const { machine, at, dir, requests } = await server(t);
  dir("project/src/.git");
  dir("shared/open");
  fs.chmodSync(at("shared/open"), 0o777);
  assert.deepEqual(await failure(prepared(machine, { rel: "project", recursive: true })), { error: "PermissionDenied", why: "git" });
  assert.deepEqual(await failure(prepared(machine, { rel: "project/src/.git", recursive: true })), { error: "PermissionDenied", why: "git" });
  assert.deepEqual(await failure(prepared(machine, { rel: "shared", recursive: true })), { error: "PermissionDenied", why: "shared-path" });
  assert.deepEqual(changes(requests), []);
  assert.equal(fs.existsSync(at("shared/open")), true);
});

test("MW15 identity: an entry changed after the walk stops the delete with Conflict, and the stop counts what went", { skip }, async (t) => {
  const { createDeletion } = await load("remoteDelete.mjs");
  const { machine, at, dir } = await server(t);
  dir("box/inner");
  fs.writeFileSync(at("box/a.md"), "a");
  fs.writeFileSync(at("box/inner/b.md"), "b");
  const { plan, walk } = await prepared(machine, { rel: "box", recursive: true });
  fs.writeFileSync(at("box/a.md"), "a changed");
  const deletion = createDeletion(plan, walk);
  assert.deepEqual(await failure((async () => { while (!(await deletion.step(machine))); })()), { error: "Conflict", why: undefined });
  assert.deepEqual({ removed: deletion.removed, total: deletion.total }, { removed: 2, total: 4 });
  assert.equal(fs.readFileSync(at("box/a.md"), "utf8"), "a changed");
  assert.equal(fs.existsSync(at("box/inner")), false);
});

test("MW15: an entry added to a folder after the walk is never removed unseen; the folder's RMDIR answers Conflict", { skip }, async (t) => {
  const { createDeletion } = await load("remoteDelete.mjs");
  const { machine, at, dir } = await server(t);
  dir("box/inner");
  const { plan, walk } = await prepared(machine, { rel: "box", recursive: true });
  fs.writeFileSync(at("box/inner/new.md"), "new");
  const deletion = createDeletion(plan, walk);
  assert.deepEqual(await failure(deletion.step(machine)), { error: "Conflict", why: undefined });
  assert.equal(fs.readFileSync(at("box/inner/new.md"), "utf8"), "new");
});

test("MW12: an entry whose name cannot be shown is counted, left, and the folder holding it stops the delete with why name", { skip: skip || nonUtf8SkipReason() }, async (t) => {
  const { createDeletion } = await load("remoteDelete.mjs");
  const { machine, at, dir } = await server(t);
  dir("box/odd");
  fs.writeFileSync(at("box/ok.md"), "ok");
  writeNonUtf8Name(at("box/odd"), [0x6e, 0xff]);
  const { plan, walk } = await prepared(machine, { rel: "box", recursive: true });
  assert.deepEqual(walk.counts, { files: 1, folders: 1, skipped: 1 });
  const deletion = createDeletion(plan, walk);
  assert.deepEqual(await failure((async () => { while (!(await deletion.step(machine))); })()), { error: "Unsupported", why: "name" });
  assert.equal(fs.readdirSync(at("box/odd")).length, 1);
});

test("MW6: the chain above the entry is checked again at each delete step", { skip }, async (t) => {
  const { createDeletion } = await load("remoteDelete.mjs");
  const { machine, at, dir, requests } = await server(t);
  dir("top/box");
  fs.writeFileSync(at("top/box/a.md"), "a");
  const { plan, walk } = await prepared(machine, { rel: "top/box", recursive: true });
  fs.chmodSync(at("top"), 0o777);
  const deletion = createDeletion(plan, walk);
  assert.deepEqual(await failure(deletion.step(machine)), { error: "PermissionDenied", why: "shared-path" });
  assert.deepEqual(changes(requests), []);
});

test("delete steps: a step stops at its budget and the next resumes; a stopped deletion refuses another step", { skip }, async (t) => {
  const { createDeletion } = await load("remoteDelete.mjs");
  const { machine, at, dir } = await server(t);
  dir("box");
  for (let i = 0; i < 40; i += 1) fs.writeFileSync(at(`box/${i}`), "");
  const { plan, walk } = await prepared(machine, { rel: "box", recursive: true });
  let clock = 0;
  const deletion = createDeletion(plan, walk, { now: () => clock });
  const slow = { ...machine, client: { ...machine.client, remove: async (p) => { clock += 10; return machine.client.remove(p); } } };
  assert.equal(await deletion.step(slow, 5), false);
  assert.equal(deletion.removed, 32);
  deletion.stop();
  assert.deepEqual(await failure(deletion.step(slow)), { error: "Interrupted", why: undefined });
  assert.equal(fs.readdirSync(at("box")).length, 8);
});
