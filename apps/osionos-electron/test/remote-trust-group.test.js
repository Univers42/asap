"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const { spawnSync } = require("node:child_process");
const { startFake, startProxied, sftpServerSkipReason, packet, u32 } = require("./support/fake-sftp-server.js");
const { trustedAbove } = require("./support/trusted-above.js");
const { world, assertNoLeak } = require("./support/machine-edits-world.js");
const skip = sftpServerSkipReason() ?? false;
const group = { gid: 1000, name: "alice" };
const trust = { uid: 1000, group };
const shared = { error: "PermissionDenied", why: "shared-path" };
const folder = { kind: "dir", uid: 1000, gid: 1000, mode: 0o775 };

test("MC2 chain and delete use the same group rule, sticky needs a next component", async () => {
  const { chainRefusal, isPrivateDir } = await import("../native/remoteTrust.mjs");
  for (const [mode, change, accepted, proof = group, next] of [
    [0o775, {}, true], [0o2775, {}, true], [0o1775, {}, true],
    [0o1777, {}, true, group, 1000], [0o775, {}, false, null],
    [0o775, { gid: 1001 }, false], [0o777, {}, false], [0o757, {}, false],
    [0o775, { gid: null }, false], [0o775, { uid: 1001 }, false],
    [0o1777, {}, false, group, 1001], [0o1777, {}, false],
  ]) {
    const node = { ...folder, mode, ...change };
    const client = { inspect: (at) => at === "/" ? node : { ...folder, mode: 0o755, uid: next } };
    const check = { uid: 1000, group: proof, dir: next ? "/child" : "/" };
    assert.deepEqual(await chainRefusal(client, check), accepted ? null : shared);
    assert.equal(isPrivateDir(node, check), accepted && !next);
  }
});

test("MC1 missing ATTR_UIDGID stays null on both LSTAT paths", async (t) => {
  const { createSftpClient } = await import("../native/sftpClient.mjs");
  const { chainRefusal, othersCannotWrite } = await import("../native/remoteTrust.mjs");
  const lstat = ({ id }, send) => send(packet(105, u32(id), u32(4), u32(0o40775)));
  const { client } = startFake(createSftpClient, { handlers: { lstat } });
  t.after(() => client.close());
  for (const node of [await client.lstat("/"), await client.inspect("/")]) {
    assert.equal(node.gid, null);
    assert.equal(othersCannotWrite(node, trust), false);
  }
  assert.deepEqual(await chainRefusal(client, { ...trust, dir: "/" }), shared);
});

async function host(t) {
  const { createSftpClient } = await import("../native/sftpClient.mjs");
  const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "machine-group-")));
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  const link = startProxied(createSftpClient, { cwd: base });
  t.after(() => link.stop());
  await link.client.ready;
  return { client: trustedAbove(link.client, base), base };
}

test("MC1 real LSTAT carries the directory gid", { skip }, async (t) => {
  const { client, base } = await host(t);
  assert.equal((await client.lstat(base)).gid, process.getgid());
  assert.equal((await client.inspect(base)).gid, process.getgid());
});

test("MC5 MC7 MC8 measured Ubuntu host proves its real group and temp gid", { skip }, async (t) => {
  if (os.userInfo().username !== "dlesieur" || process.getuid() !== 1000 || process.getgid() !== 1000) {
    return t.skip("requires the measured dlesieur UPG host and its /etc");
  }
  const { client, base } = await host(t);
  const { learnUid, readPrivateGroup } = await import("../native/remoteTrust.mjs");
  const identity = {};
  identity.uid = await learnUid(client, base, identity);
  assert.deepEqual(identity, { uid: 1000, gid: 1000 });
  assert.deepEqual(await readPrivateGroup(client, identity), { gid: 1000, name: "dlesieur" });
});

test("named residual: A cannot see POSIX ACLs", { skip }, async (t) => {
  const { client, base } = await host(t);
  const { chainRefusal } = await import("../native/remoteTrust.mjs");
  fs.chmodSync(base, 0o755);
  const acl = spawnSync("setfacl", ["-m", "u:nobody:rwx", base]);
  if (acl.error?.code === "ENOENT") return t.skip("setfacl missing");
  if (acl.status !== 0) return t.skip("filesystem refused the ACL");
  assert.equal((await client.inspect(base)).mode, 0o775);
  const proof = { uid: process.getuid(), group: { gid: process.getgid(), name: os.userInfo().username } };
  assert.equal(await chainRefusal(client, { ...proof, dir: base }), null);
});

test("MC13 header identifies POSIX ACLs", () => {
  const source = fs.readFileSync(path.join(__dirname, "../native/remoteTrust.mjs"), "utf8");
  assert.match(source.split("import {")[0], /Caveat:[\s\S]*POSIX ACL/);
});

test("MC14 SFTP request and extension tables stay closed", async () => {
  const { REQUEST, EXTENSIONS } = await import("../native/sftpWire.mjs");
  assert.deepEqual(REQUEST, {
    init: 1, open: 3, close: 4, read: 5, write: 6, lstat: 7, fstat: 8, fsetstat: 10, opendir: 11,
    readdir: 12, remove: 13, mkdir: 14, rmdir: 15, realpath: 16, stat: 17, rename: 18, extended: 200,
  });
  assert.deepEqual(EXTENSIONS, {
    "posix-rename": "posix-rename@openssh.com", fsync: "fsync@openssh.com",
    hardlink: "hardlink@openssh.com", statvfs: "statvfs@openssh.com",
  });
});

// Real writes with synthetic account records keep the grant cases independent of CI's /etc.
async function privateWorld(t, readOnly = false) {
  const at = await world(t, { readOnly });
  const raw = await at.link.run((client) => client);
  const state = { reads: 0, members: "" };
  let client = {
    ...raw,
    async inspect(name) {
      if (name === "/" || name === "/etc") return { ...folder, uid: 0, mode: 0o755 };
      if (name.startsWith("/etc/")) return { kind: "file", mode: 0o644, uid: 0 };
      const node = await raw.inspect(name);
      return { ...node, uid: 1000, gid: 1000 };
    },
    async inspectHandle(handle) {
      return { ...await raw.inspectHandle(handle), uid: 1000, gid: 1000 };
    },
    async readFile(name, { admit }) {
      if (name === "/etc/group") state.reads++;
      const bytes = Buffer.from({
        "/etc/passwd": "alice:x:1000:1000::/:/bin/sh",
        "/etc/group": "alice:x:1000:" + state.members,
        "/etc/nsswitch.conf": "passwd: files\ngroup: files",
        "/etc/security/group.conf": "",
      }[name]);
      return admit({ kind: "file", size: bytes.length }) ? bytes : null;
    },
  };
  at.link.run = (task) => task(client);
  return { ...at, state, reconnect() { client = { ...client }; } };
}

test("MC9 a fresh grant and a new link see the additional member", { skip }, async (t) => {
  const at = await privateWorld(t);
  fs.chmodSync(at.notes, 0o775);
  assert.deepEqual(await at.save("a", "x"), { ok: true, saved: 1 });
  at.state.members = "bob";
  assert.deepEqual(await at.save("b", "x"), { ok: true, saved: 1 });
  assert.equal(at.state.reads, 1);
  await at.ask({ op: "makeReadOnly" });
  assert.deepEqual(await at.ask({ op: "allowEdits" }), shared);
  assert.equal(at.state.reads, 2);
  await at.store.setAllowEdits(at.root, true);
  assert.deepEqual(await at.save("c", "x"), shared);
  at.reconnect();
  assert.deepEqual(await at.save("d", "x"), shared);
  assert.equal(at.state.reads, 3);
});

test("MC11 grant twin adds a private 775 folder with edits enabled", { skip }, async (t) => {
  const at = await privateWorld(t);
  const dir = path.join(at.base, "fresh");
  fs.mkdirSync(dir);
  fs.chmodSync(dir, 0o775);
  const added = (await at.answer({ session: at.session, op: "addRoot", rel: "fresh" })).body;
  assert.equal((await at.shown()).find((row) => row.id === added.root.id).allowEdits, true);
});

test("MC11 Allow edits twin accepts a private 775 folder and saves", { skip }, async (t) => {
  const at = await privateWorld(t, true);
  fs.chmodSync(at.notes, 0o775);
  assert.deepEqual(await at.ask({ op: "allowEdits" }), { ok: true, allowEdits: true });
  assert.deepEqual(await at.save("a.md", "hi"), { ok: true, saved: 2 });
});

test("MC11 kept grant twin saves after chmod 775 without leaking identity", { skip }, async (t) => {
  const at = await privateWorld(t);
  assert.deepEqual(await at.save("a.md", "hi"), { ok: true, saved: 2 });
  fs.chmodSync(at.notes, 0o775);
  assert.deepEqual(await at.save("b.md", "x"), { ok: true, saved: 1 });
  assertNoLeak(at);
});

test("MC11 smoke twin saves below a private 775 directory and walks it for delete", { skip }, async (t) => {
  const at = await privateWorld(t);
  const dir = path.join(at.notes, "shared");
  fs.mkdirSync(dir);
  fs.chmodSync(dir, 0o775);
  assert.deepEqual(await at.save("shared/doc.txt", "x"), { ok: true, saved: 1 });
  assert.deepEqual(await at.ask({ op: "delete", rel: "shared", recursive: true }), { ok: true, deleted: true });
});
