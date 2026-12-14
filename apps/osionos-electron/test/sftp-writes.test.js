"use strict";
// The write primitives against OpenSSH's own sftp-server (groot ruling machines-writes MW5, MW8–MW11,
// MW31; probes sftp-ops.mjs and prever.mjs), through a proxy that can bend one reply at a time.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const { startProxied, sftpServerSkipReason, reply } = require("./support/fake-sftp-server.js");

const load = (name) => import(pathToFileURL(path.join(__dirname, "..", "native", name)).href);
const wire = (error) => error?.wireCode;
// `?? false`: node 26 marks a test given `skip: null` as SKIP yet still runs it and hides its failure.
const skip = sftpServerSkipReason() ?? false;

async function server(t, options = {}) {
  const { createSftpClient } = await load("sftpClient.mjs");
  const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "asap-sftp-writes-")));
  const link = startProxied(createSftpClient, { cwd: base, ...options });
  t.after(() => { link.stop(); fs.rmSync(base, { recursive: true, force: true }); });
  await link.client.ready;
  return { ...link, base, at: (name) => path.join(base, name) };
}
const noExtensions = (frame) => (frame[4] === 2 ? reply.version([]) : undefined);
const opsSent = (requests, op) => requests.filter((req) => req.op === op);

test("MW31: the client keeps exactly the four extensions OpenSSH 9.6 advertises", { skip }, async (t) => {
  const { client } = await server(t);
  assert.deepEqual((await client.ready).extensions, ["fsync", "hardlink", "posix-rename", "statvfs"]);
});

test("MW5/MW8/MW9: an exclusive temp is ours at 0600, takes a multi-chunk write in 32 KiB pieces and a 0644 mode", { skip }, async (t) => {
  const { client, requests, at } = await server(t);
  const bytes = Buffer.alloc((100 << 10) + 7, 0x61);
  const handle = await client.createExclusive(at(".osionos-temp.tmp"));
  const own = await client.inspectHandle(handle);
  assert.equal(own.uid, process.getuid());
  assert.equal(own.mode, 0o600);
  await client.writeAll(handle, bytes);
  await client.setMode(handle, 0o644);
  assert.equal(await client.fsync(handle), true);
  await client.closeHandle(handle);
  assert.deepEqual(fs.readFileSync(at(".osionos-temp.tmp")), bytes);
  assert.equal(fs.statSync(at(".osionos-temp.tmp")).mode & 0o7777, 0o644);
  const writes = opsSent(requests, "write");
  assert.equal(writes.length, 4);
  for (const req of writes) assert.ok(req.rest.readUInt32BE(8) <= 32 << 10, "every WRITE is at most 32 KiB");
});

test("F2/MW8: an exclusive create refuses an existing name and a dangling link, and creates nothing through the link", { skip }, async (t) => {
  const { client, at } = await server(t);
  fs.writeFileSync(at("taken"), "keep");
  fs.symlinkSync(at("elsewhere"), at("dangling"));
  assert.ok(await client.createExclusive(at("taken")).then(() => false, () => true));
  assert.ok(await client.createExclusive(at("dangling")).then(() => false, () => true));
  assert.equal(fs.readFileSync(at("taken"), "utf8"), "keep");
  assert.equal(fs.existsSync(at("elsewhere")), false);
});

test("F4/MW10: a plain rename onto an existing name fails with both intact; posix-rename replaces", { skip }, async (t) => {
  const { client, at } = await server(t);
  fs.writeFileSync(at("a"), "A");
  fs.writeFileSync(at("b"), "B");
  assert.ok(await client.rename(at("a"), at("b")).then(() => false, () => true));
  assert.deepEqual([fs.readFileSync(at("a"), "utf8"), fs.readFileSync(at("b"), "utf8")], ["A", "B"]);
  await client.posixRename(at("a"), at("b"));
  assert.equal(fs.existsSync(at("a")), false);
  assert.equal(fs.readFileSync(at("b"), "utf8"), "A");
  await client.rename(at("b"), at("c"));
  assert.equal(fs.readFileSync(at("c"), "utf8"), "A");
});

test("hardlink adds a second name and never replaces one; remove, mkdir and rmdir do what they say", { skip }, async (t) => {
  const { client, at } = await server(t);
  fs.writeFileSync(at("a"), "A");
  fs.writeFileSync(at("taken"), "T");
  await client.hardlink(at("a"), at("b"));
  assert.equal(fs.statSync(at("b")).nlink, 2);
  assert.ok(await client.hardlink(at("a"), at("taken")).then(() => false, () => true));
  assert.equal(fs.readFileSync(at("taken"), "utf8"), "T");
  await client.remove(at("a"));
  assert.equal(fs.existsSync(at("a")), false);
  await client.mkdir(at("d"), 0o755);
  const dir = await client.inspect(at("d"));
  assert.deepEqual([dir.kind, dir.uid, dir.mode], ["dir", process.getuid(), 0o755]);
  await client.rmdir(at("d"));
  assert.equal(fs.existsSync(at("d")), false);
  assert.equal(wire(await client.remove(at("gone")).catch((e) => e)), "NotFound");
});

test("F12: statvfs gives a free-byte hint as a number", { skip }, async (t) => {
  const { client, base } = await server(t);
  const free = await client.freeBytes(base);
  assert.ok(Number.isSafeInteger(free) && free > 0, `free ${free}`);
});

test("MW14/MW31: an extension the server did not advertise is refused before anything is sent", { skip }, async (t) => {
  const { client, requests, at } = await server(t, { onReply: noExtensions });
  fs.writeFileSync(at("a"), "A");
  assert.deepEqual((await client.ready).extensions, []);
  assert.equal(wire(await client.posixRename(at("a"), at("b")).catch((e) => e)), "Unsupported");
  assert.equal(wire(await client.hardlink(at("a"), at("b")).catch((e) => e)), "Unsupported");
  assert.equal(await client.freeBytes(at("a")), null);
  const handle = await client.createExclusive(at("t"));
  assert.equal(await client.fsync(handle), false);
  await client.closeHandle(handle);
  assert.equal(requests.filter((req) => req.type === 200).length, 0);
  assert.equal(fs.existsSync(at("b")), false);
});

test("MW11: a WRITE answered with STATUS 4 rejects once every write already sent has been answered", { skip }, async (t) => {
  let writes = 0;
  const onRequest = (req) => {
    if (req.op !== "write") return undefined;
    writes += 1;
    return writes === 2 ? { answer: reply.status(req.id, 4) } : undefined;
  };
  const { client, at } = await server(t, { onRequest });
  const handle = await client.createExclusive(at("t"));
  assert.equal(wire(await client.writeAll(handle, Buffer.alloc(300 << 10)).catch((e) => e)), "Io");
  assert.ok(writes < 10, `writes stop after the failure (${writes} of 10 sent)`);
  await client.closeHandle(handle);
});

test("MW11: a CLOSE answered with STATUS 4 rejects", { skip }, async (t) => {
  const onRequest = (req) => (req.op === "close" ? { answer: reply.status(req.id, 4), forward: true } : undefined);
  const { client, at } = await server(t, { onRequest });
  const handle = await client.createExclusive(at("t"));
  assert.equal(wire(await client.closeHandle(handle).catch((e) => e)), "Io");
});

test("W3: writeAt lands bytes at an offset, so a transfer writes a file in chunks over several link runs", { skip }, async (t) => {
  const { client, at } = await server(t);
  const handle = await client.createExclusive(at(".osionos-part.part"));
  await client.writeAt(handle, 0, Buffer.from("abc"));
  await client.writeAt(handle, 3, Buffer.alloc(40 << 10, 0x62));
  await client.closeHandle(handle);
  assert.deepEqual(fs.readFileSync(at(".osionos-part.part")), Buffer.concat([Buffer.from("abc"), Buffer.alloc(40 << 10, 0x62)]));
});
