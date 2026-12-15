"use strict";
// A machine folder's rename and move against OpenSSH's own sftp-server (groot ruling machines-writes
// MW6, MW10, MW12; WRITES-CONTRACT rename/move; probe dirrename.mjs). Each test names its condition.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const { startProxied, sftpServerSkipReason } = require("./support/fake-sftp-server.js");
const { trustedAbove } = require("./support/trusted-above.js");

const load = (name) => import(pathToFileURL(path.join(__dirname, "..", "native", name)).href);
const skip = sftpServerSkipReason() ?? false;
// Windows has no POSIX uid; every test that reads UID skips there with sftp-server.
const UID = process.getuid?.();

async function server(t) {
  const { createSftpClient } = await load("sftpClient.mjs");
  const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "asap-remote-moves-")));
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
const renames = (requests) => requests.filter((req) => req.op === "rename" || req.op === "posix-rename").map((req) => req.op);

async function rename(machine, request) {
  const { renameEntry } = await load("remoteMoves.mjs");
  return renameEntry(machine, { overwrite: false, ...request });
}
async function move(machine, request) {
  const { moveEntry } = await load("remoteMoves.mjs");
  return moveEntry(machine, request);
}

test("MW10: a rename in the same folder answers the new rel and sends one plain RENAME, never posix-rename", { skip }, async (t) => {
  const { machine, at, dir, requests } = await server(t);
  dir("sub");
  fs.writeFileSync(at("sub/a.md"), "a");
  assert.deepEqual(await rename(machine, { rel: "sub/a.md", to: "sub/b.md" }), { rel: "sub/b.md" });
  assert.equal(fs.readFileSync(at("sub/b.md"), "utf8"), "a");
  assert.equal(fs.existsSync(at("sub/a.md")), false);
  assert.deepEqual(renames(requests), ["rename"]);
});

test("contract: a rename with overwrite, to another folder, or onto a taken name is refused and nothing moves", { skip }, async (t) => {
  const { machine, at, dir } = await server(t);
  dir("sub");
  fs.writeFileSync(at("a.md"), "a");
  fs.writeFileSync(at("b.md"), "b");
  assert.deepEqual(await failure(rename(machine, { rel: "a.md", to: "c.md", overwrite: true })), { error: "Unsupported", why: undefined });
  assert.deepEqual(await failure(rename(machine, { rel: "a.md", to: "sub/a.md" })), { error: "Unsupported", why: undefined });
  assert.deepEqual(await failure(rename(machine, { rel: "a.md", to: "b.md" })), { error: "AlreadyExists", why: undefined });
  assert.deepEqual(await failure(rename(machine, { rel: "gone.md", to: "c.md" })), { error: "NotFound", why: undefined });
  assert.equal(fs.readFileSync(at("a.md"), "utf8"), "a");
  assert.equal(fs.readFileSync(at("b.md"), "utf8"), "b");
});

test("MW10 (dirrename.mjs): a folder renamed onto an existing empty folder is refused and both stay intact", { skip }, async (t) => {
  const { machine, at, dir } = await server(t);
  dir("one");
  dir("two");
  fs.writeFileSync(at("one/x.md"), "x");
  assert.equal((await failure(rename(machine, { rel: "one", to: "two" }))).error, "AlreadyExists");
  assert.equal(fs.readFileSync(at("one/x.md"), "utf8"), "x");
  assert.deepEqual(fs.readdirSync(at("two")), []);
});

test("MW10: a rename the server refuses as taken (a name made after the check) answers AlreadyExists, mapped by LSTAT", { skip }, async (t) => {
  const { renameEntry } = await load("remoteMoves.mjs");
  const { machine, at } = await server(t);
  fs.writeFileSync(at("a.md"), "a");
  const racing = { ...machine.client, rename: async (from, to) => { fs.writeFileSync(at("b.md"), "theirs"); return machine.client.rename(from, to); } };
  assert.equal((await failure(renameEntry({ ...machine, client: racing }, { rel: "a.md", to: "b.md", overwrite: false }))).error, "AlreadyExists");
  assert.equal(fs.readFileSync(at("b.md"), "utf8"), "theirs");
  assert.equal(fs.readFileSync(at("a.md"), "utf8"), "a");
});

test("contract git: a rename of, into or of a folder holding .git is refused with why git", { skip }, async (t) => {
  const { machine, at, dir } = await server(t);
  dir("repo/.git");
  fs.writeFileSync(at("a.md"), "a");
  assert.deepEqual(await failure(rename(machine, { rel: "a.md", to: ".git" })), { error: "PermissionDenied", why: "git" });
  assert.deepEqual(await failure(rename(machine, { rel: "repo/.git", to: "repo/git" })), { error: "PermissionDenied", why: "git" });
  assert.deepEqual(await failure(rename(machine, { rel: "repo", to: "project" })), { error: "PermissionDenied", why: "git" });
  assert.equal(fs.existsSync(at("repo/.git")), true);
});

test("MW12: a new name that does not round-trip UTF-8 is refused with why name before any request", { skip }, async (t) => {
  const { machine, at, requests } = await server(t);
  fs.writeFileSync(at("a.md"), "a");
  const before = requests.length;
  assert.deepEqual(await failure(rename(machine, { rel: "a.md", to: "a\ud800.md" })), { error: "Unsupported", why: "name" });
  assert.deepEqual(await failure(rename(machine, { rel: "a.md", to: `${"x".repeat(256)}.md` })), { error: "Unsupported", why: "name" });
  assert.equal(requests.length, before);
});

test("MW7/MW10: a link is renamed as a link; its target keeps its name", { skip }, async (t) => {
  const { machine, at } = await server(t);
  fs.writeFileSync(at("real.md"), "r");
  fs.symlinkSync("real.md", at("link.md"));
  assert.deepEqual(await rename(machine, { rel: "link.md", to: "other.md" }), { rel: "other.md" });
  assert.equal(fs.lstatSync(at("other.md")).isSymbolicLink(), true);
  assert.equal(fs.readFileSync(at("real.md"), "utf8"), "r");
});

test("MW6: a rename in a folder others can write into is refused with why shared-path", { skip }, async (t) => {
  const { machine, at, dir } = await server(t);
  dir("open");
  fs.writeFileSync(at("open/a.md"), "a");
  fs.chmodSync(at("open"), 0o777);
  assert.deepEqual(await failure(rename(machine, { rel: "open/a.md", to: "open/b.md" })), { error: "PermissionDenied", why: "shared-path" });
  assert.equal(fs.existsSync(at("open/a.md")), true);
});

test("contract move: into a sibling folder and to the top, answering the new rel, by plain RENAME", { skip }, async (t) => {
  const { machine, at, dir, requests } = await server(t);
  dir("from");
  dir("to");
  fs.writeFileSync(at("from/a.md"), "a");
  assert.deepEqual(await move(machine, { rel: "from/a.md", toDir: "to" }), { rel: "to/a.md" });
  assert.deepEqual(await move(machine, { rel: "to/a.md", toDir: "" }), { rel: "a.md" });
  assert.equal(fs.readFileSync(at("a.md"), "utf8"), "a");
  assert.deepEqual(renames(requests), ["rename", "rename"]);
});

test("contract move: never into itself, lexically or through a link; a file as toDir is NotADirectory; a taken name AlreadyExists", { skip }, async (t) => {
  const { machine, at, dir } = await server(t);
  dir("box/inner");
  fs.symlinkSync("box/inner", at("door"));
  fs.writeFileSync(at("file.md"), "f");
  fs.writeFileSync(at("box/file.md"), "theirs");
  assert.equal((await failure(move(machine, { rel: "box", toDir: "box" }))).error, "Unsupported");
  assert.equal((await failure(move(machine, { rel: "box", toDir: "box/inner" }))).error, "Unsupported");
  assert.equal((await failure(move(machine, { rel: "box", toDir: "door" }))).error, "Unsupported");
  assert.equal((await failure(move(machine, { rel: "box", toDir: "file.md" }))).error, "NotADirectory");
  assert.equal((await failure(move(machine, { rel: "file.md", toDir: "box" }))).error, "AlreadyExists");
  assert.equal((await failure(move(machine, { rel: "file.md", toDir: "nowhere" }))).error, "NotFound");
  assert.equal(fs.readFileSync(at("box/file.md"), "utf8"), "theirs");
});

test("MW6: a move into a folder others can write into is refused with why shared-path", { skip }, async (t) => {
  const { machine, at, dir } = await server(t);
  dir("open");
  fs.chmodSync(at("open"), 0o777);
  fs.writeFileSync(at("a.md"), "a");
  assert.deepEqual(await failure(move(machine, { rel: "a.md", toDir: "open" })), { error: "PermissionDenied", why: "shared-path" });
  assert.equal(fs.existsSync(at("a.md")), true);
});

test("contract git/too-large: a folder holding .git deep down, or past the walk's caps, is not moved", { skip }, async (t) => {
  const { WALK_LIMITS } = await load("remoteWalk.mjs");
  const { machine, at, dir } = await server(t);
  dir("project/src/vendor/.git");
  dir("dest");
  const deep = Array.from({ length: WALK_LIMITS.depth + 1 }, (_, i) => `d${i}`).join("/");
  dir(`tall/${deep}`);
  assert.deepEqual(await failure(move(machine, { rel: "project", toDir: "dest" })), { error: "PermissionDenied", why: "git" });
  assert.deepEqual(await failure(move(machine, { rel: "tall", toDir: "dest" })), { error: "TooLarge", why: "too-large" });
  assert.equal(fs.existsSync(at("project/src/vendor/.git")), true);
  assert.equal(fs.existsSync(at("tall/d0")), true);
});

test("MW15 caps: the walk takes exactly 5 000 entries and refuses the 5 001st", { skip }, async (t) => {
  const { createWalk, WALK_LIMITS } = await load("remoteWalk.mjs");
  const { machine, at, dir, base } = await server(t);
  dir("full");
  for (let i = 0; i < WALK_LIMITS.entries - 1; i += 1) fs.writeFileSync(at(`full/${i}`), "");
  const walk = createWalk(`${base}/full`);
  while (!(await walk.step(machine.client)));
  assert.deepEqual(walk.counts, { files: WALK_LIMITS.entries - 1, folders: 0, skipped: 0 });
  fs.writeFileSync(at("full/one-more"), "");
  const again = createWalk(`${base}/full`);
  assert.deepEqual(await failure(again.step(machine.client)), { error: "TooLarge", why: "too-large" });
});

test("walk: a step stops at its budget and a later step resumes; past the total time it is too-large", { skip }, async (t) => {
  const { createWalk } = await load("remoteWalk.mjs");
  const { machine, dir, base } = await server(t);
  dir("a/b/c");
  let clock = 0;
  const now = () => clock;
  const walk = createWalk(`${base}/a`, { now, limits: { entries: 10, depth: 5, ms: 100 } });
  const slow = { ...machine.client, list: async (p) => { clock += 30; return machine.client.list(p); } };
  assert.equal(await walk.step(slow, 20), false);
  assert.equal(await walk.step(slow, 1000), true);
  assert.deepEqual(walk.counts, { files: 0, folders: 2, skipped: 0 });
  const late = createWalk(`${base}/a`, { now, limits: { entries: 10, depth: 5, ms: 40 } });
  assert.deepEqual(await failure(late.step(slow, 1000)), { error: "TooLarge", why: "too-large" });
});
