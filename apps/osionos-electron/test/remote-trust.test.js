"use strict";
// What a machine folder must prove before it takes a write (groot ruling machines-writes MW5, MW6,
// MW12, MW13, MW20; probes intermediate.mjs and lib.mjs): the names it may use, our uid on the
// server, a chain of folders no other user can swap, and a RENAME that never replaces.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const { startProxied, sftpServerSkipReason, reply, u32 } = require("./support/fake-sftp-server.js");
const { trustedAbove } = require("./support/trusted-above.js");

const load = (name) => import(pathToFileURL(path.join(__dirname, "..", "native", name)).href);
const skip = sftpServerSkipReason() ?? false;
// The stubs stand for a machine owned by us; Windows has no POSIX uid of its own, so they take 1000.
const UID = process.getuid?.() ?? 1000;

test("WRITES-CONTRACT: a machine why is one of a closed set and always travels with its own code", async () => {
  const { refused, MACHINE_WHY } = await load("remoteTrust.mjs");
  assert.deepEqual({ ...MACHINE_WHY }, {
    os: "PermissionDenied", git: "PermissionDenied", "too-large": "TooLarge", "shared-path": "PermissionDenied", "not-yours": "ReadOnly",
    "unsafe-rename": "ReadOnly", "no-atomic-replace": "Unsupported", name: "Unsupported", "server-read-only": "ReadOnly",
    "cannot-repair": "PermissionDenied",
  });
  assert.ok(Object.isFrozen(MACHINE_WHY));
  for (const [why, code] of Object.entries(MACHINE_WHY)) {
    // "cannot-repair" travels only with its own closed reason (MC22).
    const error = why === "cannot-repair" ? refused(code, why, "root") : refused(code, why);
    assert.deepEqual([error.wireCode, error.why], [code, why]);
  }
  assert.throws(() => refused("ReadOnly", "git"), /git/);
  assert.throws(() => refused("ReadOnly", "page"), /page/);
});

test("MW20: only the MW7 temp grammar is ours to hide", async () => {
  const { isOurTemp, tempName } = await load("remoteNames.mjs");
  assert.match(tempName(), /^\.osionos-[0-9a-f]{32}\.tmp$/);
  assert.notEqual(tempName(), tempName());
  assert.equal(isOurTemp(`.osionos-${"a".repeat(32)}.tmp`), true);
  assert.equal(isOurTemp(`.osionos-${"a".repeat(32)}.part`), true);
  for (const shown of [".notes.osionos-x.tmp", `.osionos-${"A".repeat(32)}.tmp`, `.osionos-${"a".repeat(31)}.tmp`, `x.osionos-${"a".repeat(32)}.tmp`, `.osionos-${"a".repeat(32)}.tmp.bak`]) {
    assert.equal(isOurTemp(shown), false, shown);
  }
});

test("MW12: a name over 255 bytes or one that does not round-trip UTF-8 is refused", async () => {
  const { isWritableName } = await load("remoteNames.mjs");
  assert.equal(isWritableName("a".repeat(255)), true);
  assert.equal(isWritableName("é".repeat(127)), true);
  assert.equal(isWritableName("a".repeat(256)), false);
  assert.equal(isWritableName("é".repeat(128)), false);
  for (const bad of ["", ".", "..", "a/b", "a\0b", "bad\ud800", 7, null]) assert.equal(isWritableName(bad), false, String(bad));
});

// A stub server: `nodes` maps a path to what LSTAT answers for it.
const stub = (nodes) => ({
  async inspect(at) {
    if (!(at in nodes)) throw Object.assign(new Error("NotFound"), { wireCode: "NotFound" });
    return nodes[at];
  },
});
const dir = (uid, mode) => ({ kind: "dir", uid, mode });
const SYSTEM = { "/": dir(0, 0o755), "/tmp": dir(0, 0o1777), "/home": dir(0, 0o755) };

test("MW6: a chain of folders owned by us or root, writable by no one else, passes; /tmp/<ours> passes", async () => {
  const { chainRefusal } = await load("remoteTrust.mjs");
  const client = stub({ ...SYSTEM, "/home/me": dir(UID, 0o755), "/home/me/notes": dir(UID, 0o700), "/tmp/ours": dir(UID, 0o755) });
  assert.equal(await chainRefusal(client, { uid: UID, dir: "/home/me/notes" }), null);
  assert.equal(await chainRefusal(client, { uid: UID, dir: "/tmp/ours" }), null);
});

test("MW6: another user's folder, a group-writable middle, a link, or an unreadable folder refuses with shared-path", async () => {
  const { chainRefusal } = await load("remoteTrust.mjs");
  const refused = { error: "PermissionDenied", why: "shared-path" };
  const cases = {
    "/tmp/theirs/x": { "/tmp/theirs": dir(UID + 1, 0o755), "/tmp/theirs/x": dir(UID, 0o755) },
    "/home/me/g/x": { "/home/me": dir(UID, 0o755), "/home/me/g": dir(UID, 0o775), "/home/me/g/x": dir(UID, 0o755) },
    "/home/me/o/x": { "/home/me": dir(UID, 0o755), "/home/me/o": dir(UID, 0o757), "/home/me/o/x": dir(UID, 0o755) },
    "/home/me/l/x": { "/home/me": dir(UID, 0o755), "/home/me/l": { kind: "symlink", uid: UID, mode: 0o777 }, "/home/me/l/x": dir(UID, 0o755) },
    "/home/me/gone/x": { "/home/me": dir(UID, 0o755) },
    "/home/me/nomode": { "/home/me": dir(UID, 0o755), "/home/me/nomode": dir(UID, null) },
    "/home/me/sticky": { "/home/me": dir(UID, 0o755), "/home/me/sticky": dir(UID, 0o1777) },
  };
  for (const [at, nodes] of Object.entries(cases)) {
    assert.deepEqual(await chainRefusal(stub({ ...SYSTEM, ...nodes }), { uid: UID, dir: at }), refused, at);
  }
});

async function server(t, options = {}) {
  const { createSftpClient } = await load("sftpClient.mjs");
  const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "asap-remote-trust-")));
  const link = startProxied(createSftpClient, { cwd: base, ...options });
  t.after(() => { link.stop(); fs.rmSync(base, { recursive: true, force: true }); });
  await link.client.ready;
  return { ...link, client: trustedAbove(link.client, base), base, at: (name) => path.join(base, name) };
}
const left = (base) => fs.readdirSync(base).filter((name) => name.startsWith(".osionos-"));

test("MW6 (intermediate.mjs): a g+w middle folder refuses the chain, so outside/ is never reached", { skip }, async (t) => {
  const { chainRefusal } = await load("remoteTrust.mjs");
  const { client, at } = await server(t);
  fs.mkdirSync(at("shown/sub"), { recursive: true, mode: 0o755 });
  fs.mkdirSync(at("outside"));
  for (const name of ["shown", "shown/sub"]) fs.chmodSync(at(name), 0o755);
  fs.writeFileSync(at("outside/victim"), "keep");
  assert.equal(await chainRefusal(client, { uid: UID, dir: at("shown/sub") }), null);
  fs.chmodSync(at("shown"), 0o775);
  fs.rmSync(at("shown/sub"), { recursive: true });
  fs.symlinkSync(at("outside"), at("shown/sub"));
  assert.deepEqual(await chainRefusal(client, { uid: UID, dir: at("shown/sub") }), { error: "PermissionDenied", why: "shared-path" });
  assert.equal(fs.readFileSync(at("outside/victim"), "utf8"), "keep");
});

test("MW5: our uid is the owner of our own exclusive temp, which is removed again", { skip }, async (t) => {
  const { learnUid } = await load("remoteTrust.mjs");
  const { client, base, requests } = await server(t);
  assert.equal(await learnUid(client, base), UID);
  assert.deepEqual(left(base), []);
  const opened = requests.find((req) => req.op === "open");
  assert.match(path.basename(opened.text), /^\.osionos-[0-9a-f]{32}\.tmp$/);
  assert.equal(opened.rest.readUInt32BE(0), 0x2a);
});

test("MW5: a server that refuses the temp, or will not remove it, leaves the uid unknown", { skip }, async (t) => {
  const { learnUid } = await load("remoteTrust.mjs");
  const refuseOpen = await server(t, { onRequest: (req) => (req.op === "open" ? { answer: reply.status(req.id, 3) } : undefined) });
  assert.equal(await learnUid(refuseOpen.client, refuseOpen.base), null);
  const keepTemp = await server(t, { onRequest: (req) => (req.op === "remove" ? { answer: reply.status(req.id, 4) } : undefined) });
  assert.equal(await learnUid(keepTemp.client, keepTemp.base), null);
});

test("MW13: OpenSSH's plain RENAME onto a taken name fails, so the self-test passes and leaves nothing", { skip }, async (t) => {
  const { renameRefusesTaken } = await load("remoteTrust.mjs");
  const { client, base } = await server(t);
  assert.equal(await renameRefusesTaken(client, base), true);
  assert.deepEqual(left(base), []);
});

test("MW13: a server whose RENAME replaces fails the self-test and leaves nothing", { skip }, async (t) => {
  const { renameRefusesTaken } = await load("remoteTrust.mjs");
  const ext = Buffer.from("posix-rename@openssh.com");
  // The request's id and both paths stay; only the opcode becomes posix-rename, which replaces.
  const asPosix = (req) => {
    if (req.op !== "rename") return undefined;
    const body = Buffer.concat([Buffer.from([200]), u32(req.id), u32(ext.length), ext, u32(req.arg.length), req.arg, req.rest]);
    return { replace: Buffer.concat([u32(body.length), body]) };
  };
  const { client, base } = await server(t, { onRequest: asPosix });
  assert.equal(await renameRefusesTaken(client, base), false);
  assert.deepEqual(left(base), []);
});
