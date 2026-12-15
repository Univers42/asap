"use strict";
// The OpenSSH proxy can omit individual attributes while keeping the real save path.
const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const { startProxied, sftpServerSkipReason, reply, packet, u32, u64 } = require("./support/fake-sftp-server.js");
const { trustedAbove } = require("./support/trusted-above.js");
const load = (name) => import(pathToFileURL(path.join(__dirname, "..", "native", name)).href);
const skip = sftpServerSkipReason() ?? false;
// Windows has no POSIX uid; every test that reads UID skips there with sftp-server.
const UID = process.getuid?.();
const sha = (text) => crypto.createHash("sha256").update(text).digest("hex");
const REPLACE = (loaded) => ({ expect: sha(loaded), create: false, overwrite: true });
const CREATE = { expect: null, create: true, overwrite: false };
const ALL = [["posix-rename@openssh.com", "1"], ["statvfs@openssh.com", "2"], ["fsync@openssh.com", "1"], ["hardlink@openssh.com", "1"]];
const only = (names) => (frame) => (frame[4] === 2 ? reply.version(ALL.filter(([name]) => names.includes(name.split("@")[0]))) : undefined);
const statvfs = (id, free) => packet(201, u32(id), u64(1), u64(1), u64(free), u64(free), u64(free), ...Array.from({ length: 6 }, () => u64(1)));
async function server(t, options = {}) {
  const { createSftpClient } = await load("sftpClient.mjs");
  const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "asap-remote-save-")));
  const link = startProxied(createSftpClient, { cwd: base, ...options });
  t.after(() => { link.stop(); fs.rmSync(base, { recursive: true, force: true }); });
  await link.client.ready;
  const at = (name) => path.join(base, name);
  const machine = { client: trustedAbove(link.client, base), root: base, uid: UID };
  return { ...link, base, at, machine };
}
const left = (dir) => fs.readdirSync(dir).filter((name) => name.startsWith(".osionos-"));
const opsOf = (requests) => requests.map((req) => req.op);
const failure = (promise) => promise.then(() => assert.fail("expected a refusal"), (error) => ({ error: error.wireCode, why: error.why }));
test("MW7/MW9/MW10: a save lands on the file's realpath with its mode & 0o777, through posix-rename, leaving no temp", { skip }, async (t) => {
  const { saveFile } = await load("remoteSave.mjs");
  const { machine, at, base, requests } = await server(t);
  fs.writeFileSync(at("a.md"), "old");
  fs.chmodSync(at("a.md"), 0o4755);
  await saveFile(machine, { rel: "a.md", bytes: Buffer.from("new"), options: REPLACE("old") });
  assert.equal(fs.readFileSync(at("a.md"), "utf8"), "new");
  assert.equal(fs.statSync(at("a.md")).mode & 0o7777, 0o755);
  assert.deepEqual(left(base), []);
  const modes = requests.filter((req) => req.op === "fsetstat").map((req) => req.rest.readUInt32BE(4));
  assert.deepEqual(modes, [0o755]);
  assert.equal(requests.filter((req) => req.op === "rename").length, 0, "a save never sends a plain RENAME");
  const swap = requests.find((req) => req.op === "posix-rename");
  assert.match(path.basename(swap.text), /^\.osionos-[0-9a-f]{32}\.tmp$/);
});
test("MW7: a link to a file inside the root saves onto the link's target and stays a link", { skip }, async (t) => {
  const { saveFile } = await load("remoteSave.mjs");
  const { machine, at, base } = await server(t);
  fs.mkdirSync(at("sub"), { mode: 0o755 });
  fs.chmodSync(at("sub"), 0o755);
  fs.writeFileSync(at("sub/real.md"), "old");
  fs.symlinkSync("sub/real.md", at("alias.md"));
  await saveFile(machine, { rel: "alias.md", bytes: Buffer.from("new"), options: REPLACE("old") });
  assert.equal(fs.lstatSync(at("alias.md")).isSymbolicLink(), true);
  assert.equal(fs.readFileSync(at("sub/real.md"), "utf8"), "new");
  assert.deepEqual([...left(base), ...left(at("sub"))], []);
});
test("MW7/MW12: a 250-byte name saves; a 300-byte or non-UTF-8 name is refused before any request", { skip }, async (t) => {
  const { saveFile, makeFolder } = await load("remoteSave.mjs");
  const { machine, at, requests } = await server(t);
  const long = `${"n".repeat(247)}.md`;
  await saveFile(machine, { rel: long, bytes: Buffer.from("one"), options: CREATE });
  await saveFile(machine, { rel: long, bytes: Buffer.from("two"), options: REPLACE("one") });
  assert.equal(fs.readFileSync(at(long), "utf8"), "two");
  const sent = requests.length;
  const name = { error: "Unsupported", why: "name" };
  assert.deepEqual(await failure(saveFile(machine, { rel: "n".repeat(300), bytes: Buffer.from("x"), options: CREATE })), name);
  assert.deepEqual(await failure(saveFile(machine, { rel: "bad\ud800.md", bytes: Buffer.from("x"), options: CREATE })), name);
  assert.deepEqual(await failure(makeFolder(machine, { rel: `sub/${"d".repeat(256)}` })), name);
  assert.equal(requests.length, sent);
});
test("MW7: a file of another uid is ReadOnly (not-yours) and unchanged", { skip }, async (t) => {
  const { saveFile } = await load("remoteSave.mjs");
  let file = null;
  // LSTAT of the file answers with uid + 1: flags, size (u64), then the uid.
  const onReply = (frame, req) => {
    if (req?.op !== "lstat" || req.text !== file || frame[4] !== 105) return undefined;
    const bent = Buffer.from(frame);
    assert.equal(bent.readUInt32BE(9) & 0x3, 0x3);
    bent.writeUInt32BE(UID + 1, 21);
    return bent;
  };
  const { machine, at, base } = await server(t, { onReply });
  file = at("theirs.md");
  fs.writeFileSync(file, "keep");
  assert.deepEqual(await failure(saveFile(machine, { rel: "theirs.md", bytes: Buffer.from("x"), options: REPLACE("keep") })), { error: "ReadOnly", why: "not-yours" });
  assert.equal(fs.readFileSync(file, "utf8"), "keep");
  assert.deepEqual(left(base), []);
});
test("a save never clobbers: another hash is Conflict, a taken name is AlreadyExists, a folder is IsADirectory", { skip }, async (t) => {
  const { saveFile } = await load("remoteSave.mjs");
  const { machine, at } = await server(t);
  fs.writeFileSync(at("a.md"), "disk");
  fs.mkdirSync(at("d"));
  const save = (rel, options) => failure(saveFile(machine, { rel, bytes: Buffer.from("x"), options }));
  assert.equal((await save("a.md", REPLACE("loaded"))).error, "Conflict");
  assert.equal((await save("a.md", { expect: null, create: true, overwrite: true })).error, "Conflict");
  assert.equal((await save("a.md", CREATE)).error, "AlreadyExists");
  assert.equal((await save("d", REPLACE("x"))).error, "IsADirectory");
  assert.equal((await save("gone.md", REPLACE("x"))).error, "NotFound");
  assert.equal((await save("gone.md", { expect: sha("x"), create: true, overwrite: true })).error, "Conflict");
  assert.equal(fs.readFileSync(at("a.md"), "utf8"), "disk");
  assert.equal(fs.existsSync(at("gone.md")), false);
});
test("MW8: a 0555 folder refuses the temp with PermissionDenied and the file is unchanged", { skip }, async (t) => {
  const { saveFile } = await load("remoteSave.mjs");
  const { machine, at } = await server(t);
  fs.mkdirSync(at("locked"));
  fs.writeFileSync(at("locked/a.md"), "keep");
  fs.chmodSync(at("locked"), 0o555);
  try {
    assert.equal((await failure(saveFile(machine, { rel: "locked/a.md", bytes: Buffer.from("x"), options: REPLACE("keep") }))).error, "PermissionDenied");
    assert.equal(fs.readFileSync(at("locked/a.md"), "utf8"), "keep");
    assert.deepEqual(fs.readdirSync(at("locked")), ["a.md"]);
  } finally {
    fs.chmodSync(at("locked"), 0o755);
  }
});
test("MW11: a free-space pre-check under the size refuses with NoSpace before any OPEN", { skip }, async (t) => {
  const { saveFile } = await load("remoteSave.mjs");
  const onRequest = (req) => (req.op === "statvfs" ? { answer: statvfs(req.id, 2) } : undefined);
  const { machine, at, requests } = await server(t, { onRequest });
  assert.equal((await failure(saveFile(machine, { rel: "big.md", bytes: Buffer.from("three"), options: CREATE }))).error, "NoSpace");
  assert.equal(requests.filter((req) => req.op === "open").length, 0);
  assert.equal(fs.existsSync(at("big.md")), false);
});
test("MW11: a WRITE failing on a full disk gives NoSpace, any other WRITE failure Interrupted, and no temp is left", { skip }, async (t) => {
  const { saveFile } = await load("remoteSave.mjs");
  for (const [free, code] of [[1, "NoSpace"], [1 << 30, "Interrupted"]]) {
    let checks = 0;
    const onRequest = (req) => {
      if (req.op === "write") return { answer: reply.status(req.id, 4) };
      if (req.op !== "statvfs") return undefined;
      checks += 1;
      return { answer: statvfs(req.id, checks === 1 ? 1 << 30 : free) };
    };
    const { machine, at, base } = await server(t, { onRequest });
    fs.writeFileSync(at("a.md"), "keep");
    assert.equal((await failure(saveFile(machine, { rel: "a.md", bytes: Buffer.alloc(100 << 10, 0x61), options: REPLACE("keep") }))).error, code);
    assert.equal(fs.readFileSync(at("a.md"), "utf8"), "keep");
    assert.deepEqual(left(base), []);
  }
});
test("MW11: a CLOSE error does no rename, removes the temp and leaves the file whole", { skip }, async (t) => {
  const { saveFile } = await load("remoteSave.mjs");
  // Only the temp's CLOSE fails: the hash check's own READ handle closes before any WRITE.
  let wrote = false;
  const onRequest = (req) => {
    wrote ||= req.op === "write";
    return wrote && req.op === "close" ? { answer: reply.status(req.id, 4), forward: true } : undefined;
  };
  const { machine, at, base, requests } = await server(t, { onRequest });
  fs.writeFileSync(at("a.md"), "keep");
  assert.equal((await failure(saveFile(machine, { rel: "a.md", bytes: Buffer.from("new"), options: REPLACE("keep") }))).error, "Interrupted");
  assert.equal(fs.readFileSync(at("a.md"), "utf8"), "keep");
  assert.deepEqual(left(base), []);
  assert.equal(requests.filter((req) => req.op === "posix-rename" || req.op === "rename").length, 0);
});
test("MW14: without posix-rename a save over a file is refused; create and a new folder still work", { skip }, async (t) => {
  const { saveFile, makeFolder } = await load("remoteSave.mjs");
  const { machine, at, base, requests } = await server(t, { onReply: only(["statvfs", "fsync", "hardlink"]) });
  fs.writeFileSync(at("a.md"), "keep");
  assert.deepEqual(await failure(saveFile(machine, { rel: "a.md", bytes: Buffer.from("x"), options: REPLACE("keep") })), { error: "Unsupported", why: "no-atomic-replace" });
  assert.equal(fs.readFileSync(at("a.md"), "utf8"), "keep");
  assert.equal(requests.filter((req) => req.op === "open").length, 0);
  await saveFile(machine, { rel: "b.md", bytes: Buffer.from("b"), options: CREATE });
  await makeFolder(machine, { rel: "folder" });
  assert.equal(fs.readFileSync(at("b.md"), "utf8"), "b");
  assert.equal(fs.statSync(at("folder")).isDirectory(), true);
  assert.deepEqual(left(base), []);
});
test("MW9/MW10: create makes a 0644 file by hardlink, else by a plain RENAME, and never replaces one that appears meanwhile", { skip }, async (t) => {
  const { saveFile } = await load("remoteSave.mjs");
  for (const names of [["hardlink", "posix-rename"], ["posix-rename"]]) {
    let race = null;
    const onRequest = (req) => {
      if (race && (req.op === "hardlink" || req.op === "rename")) fs.writeFileSync(race, "theirs");
      return undefined;
    };
    const { machine, at, base, requests } = await server(t, { onRequest, onReply: only(names) });
    await saveFile(machine, { rel: "new.md", bytes: Buffer.from("mine"), options: CREATE });
    assert.equal(fs.readFileSync(at("new.md"), "utf8"), "mine");
    assert.equal(fs.statSync(at("new.md")).mode & 0o777, 0o644);
    assert.ok(opsOf(requests).includes(names.includes("hardlink") ? "hardlink" : "rename"), names.join());
    assert.equal(opsOf(requests).includes("posix-rename"), false, "create never uses posix-rename");
    race = at("raced.md");
    assert.equal((await failure(saveFile(machine, { rel: "raced.md", bytes: Buffer.from("mine"), options: CREATE }))).error, "AlreadyExists");
    assert.equal(fs.readFileSync(race, "utf8"), "theirs");
    assert.deepEqual(left(base), []);
  }
});
test("create through a dangling link is AlreadyExists and nothing appears at the link's target", { skip }, async (t) => {
  const { saveFile } = await load("remoteSave.mjs");
  const { machine, at, base } = await server(t);
  fs.symlinkSync("nowhere.md", at("dangling.md"));
  assert.equal((await failure(saveFile(machine, { rel: "dangling.md", bytes: Buffer.from("x"), options: CREATE }))).error, "AlreadyExists");
  assert.equal(fs.existsSync(at("nowhere.md")), false);
  assert.deepEqual(left(base), []);
});
test("MW9: a new folder is 0755 and a taken name is AlreadyExists", { skip }, async (t) => {
  const { makeFolder } = await load("remoteSave.mjs");
  const { machine, at, requests } = await server(t);
  await makeFolder(machine, { rel: "made" });
  assert.equal(fs.statSync(at("made")).mode & 0o7777, 0o755);
  assert.deepEqual(requests.filter((req) => req.op === "mkdir").map((req) => req.rest.readUInt32BE(4)), [0o755]);
  fs.writeFileSync(at("file"), "x");
  assert.equal((await failure(makeFolder(machine, { rel: "file" }))).error, "AlreadyExists");
  assert.equal((await failure(makeFolder(machine, { rel: "made" }))).error, "AlreadyExists");
  assert.equal((await failure(makeFolder(machine, { rel: "no/where" }))).error, "NotFound");
  assert.equal((await failure(makeFolder(machine, { rel: "file/inner" }))).error, "NotADirectory");
});
test("git: a .git name, or a link landing in .git, is PermissionDenied (git) with nothing written", { skip }, async (t) => {
  const { saveFile, makeFolder } = await load("remoteSave.mjs");
  const { machine, at, requests } = await server(t);
  fs.mkdirSync(at(".git"), { mode: 0o755 });
  fs.chmodSync(at(".git"), 0o755);
  fs.writeFileSync(at(".git/config"), "keep");
  fs.symlinkSync(".git", at("hooks"));
  const git = { error: "PermissionDenied", why: "git" };
  const sent = requests.length;
  assert.deepEqual(await failure(saveFile(machine, { rel: ".GIT/config", bytes: Buffer.from("x"), options: REPLACE("keep") })), git);
  assert.equal(requests.length, sent, "a .git name sends nothing");
  assert.deepEqual(await failure(saveFile(machine, { rel: "hooks/config", bytes: Buffer.from("x"), options: REPLACE("keep") })), git);
  assert.deepEqual(await failure(saveFile(machine, { rel: "hooks/new", bytes: Buffer.from("x"), options: CREATE })), git);
  assert.deepEqual(await failure(makeFolder(machine, { rel: "hooks/dir" })), git);
  assert.equal(fs.readFileSync(at(".git/config"), "utf8"), "keep");
  assert.deepEqual(fs.readdirSync(at(".git")), ["config"]);
});
test("MW6: a write under a folder others can write to is refused (shared-path) before any OPEN", { skip }, async (t) => {
  const { saveFile, makeFolder } = await load("remoteSave.mjs");
  const { machine, at, requests } = await server(t);
  fs.mkdirSync(at("shared"));
  fs.writeFileSync(at("shared/a.md"), "keep");
  fs.chmodSync(at("shared"), 0o777);
  const shared = { error: "PermissionDenied", why: "shared-path" };
  assert.deepEqual(await failure(saveFile(machine, { rel: "shared/a.md", bytes: Buffer.from("x"), options: REPLACE("keep") })), shared);
  assert.deepEqual(await failure(saveFile(machine, { rel: "shared/b.md", bytes: Buffer.from("x"), options: CREATE })), shared);
  assert.deepEqual(await failure(makeFolder(machine, { rel: "shared/d" })), shared);
  assert.equal(requests.filter((req) => req.op === "open" || req.op === "mkdir").length, 0);
  assert.deepEqual(fs.readdirSync(at("shared")), ["a.md"]);
});
test("a rel that leaves the root is PermissionDenied before anything is written", { skip }, async (t) => {
  const { saveFile } = await load("remoteSave.mjs");
  const { machine, at, base } = await server(t);
  const outside = fs.mkdtempSync(path.join(os.tmpdir(), "asap-remote-save-out-"));
  t.after(() => fs.rmSync(outside, { recursive: true, force: true }));
  fs.writeFileSync(path.join(outside, "victim"), "keep");
  fs.symlinkSync(outside, at("out"));
  assert.equal((await failure(saveFile(machine, { rel: "out/victim", bytes: Buffer.from("x"), options: REPLACE("keep") }))).error, "PermissionDenied");
  assert.equal((await failure(saveFile(machine, { rel: "out/new", bytes: Buffer.from("x"), options: CREATE }))).error, "PermissionDenied");
  assert.equal(fs.readFileSync(path.join(outside, "victim"), "utf8"), "keep");
  assert.deepEqual(fs.readdirSync(outside), ["victim"]);
  assert.deepEqual(left(base), []);
});
test("a node with mode 0o100444 and the link's uid is PermissionDenied with no temp or rename", async () => {
  const { saveFile } = await load("remoteSave.mjs");
  // An injected client needs no sftp-server, so it runs on Windows too, where UID is undefined.
  const uid = 1000;
  const calls = [];
  const client = {
    async realpath(p) { calls.push(["realpath", p]); return p; },
    async inspect(p) { calls.push(["inspect", p]); return { kind: "file", size: 4, mtimeMs: 1700000000000, uid, mode: 0o100444 }; },
    async advertised(ext) { calls.push(["advertised", ext]); return true; },
    async createExclusive(p) { calls.push(["createExclusive", p]); throw new Error("unexpected"); },
    async posixRename(from, to) { calls.push(["posixRename", from, to]); throw new Error("unexpected"); },
  };
  const machine = { client, root: "/srv/notes", uid };
  assert.equal((await failure(saveFile(machine, { rel: "ro.md", bytes: Buffer.from("new"), options: REPLACE("keep") }))).error, "PermissionDenied");
  assert.deepEqual(calls.filter(([op]) => op === "createExclusive" || op === "posixRename"), []);
});
for (const [label, uid, mode, error, why] of [
  ["other uid 0644", UID + 1, 0o644, "ReadOnly", "not-yours"],
  ["uid null → not-yours", null, 0o644, "ReadOnly", "not-yours"],
  ["mode null → refused", UID, null, "PermissionDenied", "os"],
  ["0444 own → refused (PermissionDenied:os)", UID, 0o444, "PermissionDenied", "os"],
  ["0644 own → saved", UID, 0o644],
]) {
  test(`stat.readOnly === save refuses: ${label}`, { skip }, async (t) => {
    const [{ stat }, { saveFile }] = await Promise.all([load("remoteFsOps.mjs"), load("remoteSave.mjs")]);
    const { machine, at, base } = await server(t);
    const rel = "page.md";
    fs.writeFileSync(at(rel), "old");
    fs.chmodSync(at(rel), mode ?? 0o644);
    for (const op of ["stat", "inspect"]) {
      const original = machine.client[op];
      machine.client[op] = async (p) => {
        const node = await original(p);
        return p === at(rel) ? { ...node, uid: uid === UID ? node.uid : uid, mode: mode === null ? null : node.mode } : node;
      };
    }
    const info = await stat(machine.client, base, { rel }, UID);
    const result = await saveFile(machine, { rel, bytes: Buffer.from("new"), options: REPLACE("old") })
      .then(() => null, (e) => ({ error: e.wireCode, why: e.why }));
    assert.deepEqual(result, error ? { error, why } : null);
    assert.equal(info.readOnly, result !== null);
    assert.equal(fs.readFileSync(at(rel), "utf8"), error ? "old" : "new");
    assert.deepEqual(left(base), []);
  });
}
