"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { spawn } = require("node:child_process");
const { pathToFileURL } = require("node:url");
const { startFake, reply, packet, u32, str } = require("./support/fake-sftp-server.js");
const { startSshd, sshdSkipReason } = require("./support/sshd-fixture.js");
const load = (name) => import(pathToFileURL(path.join(__dirname, "..", "native", name)).href);
const wire = (error) => error?.wireCode;
const tick = () => new Promise((resolve) => setImmediate(resolve));
async function fake(options) {
  const { createSftpClient } = await load("sftpClient.mjs");
  return startFake(createSftpClient, options);
}
const WRITE_OPS = ["write", "fstat", "fsetstat", "remove", "mkdir", "rmdir", "rename", "posix-rename", "fsync", "hardlink", "statvfs"];
const READ_OPS = ["close", "lstat", "open", "opendir", "read", "readdir", "realpath", "stat"];
test("MS2/MW31: the encoder emits the read ops, the W2 write ops and four extensions, and no setstat, symlink or copy-data", async () => {
  const { ENCODABLE, encodeRequest, encodeInit, REQUEST } = await load("sftpWire.mjs");
  assert.deepEqual([...ENCODABLE].sort(), [...READ_OPS, ...WRITE_OPS].sort());
  assert.deepEqual(Object.values(REQUEST).sort((a, b) => a - b), [1, 3, 4, 5, 6, 7, 8, 10, 11, 12, 13, 14, 15, 16, 17, 18, 200]);
  assert.equal(encodeInit()[4], 1);
  const args = { path: "/x", from: "/a", to: "/b", handle: Buffer.from("h"), offset: 0, length: 1, data: Buffer.from("d"), permissions: 0o644, pflags: 0x3a, flags: 0xff };
  for (const name of ENCODABLE) assert.ok([REQUEST[name], 200].includes(encodeRequest(name, 7, args)[4]), name);
  for (const name of ["setstat", "symlink", "extended", "copy-data", "readlink", "init", "__proto__", "toString"]) {
    assert.throws(() => encodeRequest(name, 1, args), /no encoder/, name);
  }
  const source = fs.readFileSync(path.join(__dirname, "..", "native", "sftpWire.mjs"), "utf8");
  assert.doesNotMatch(source, /copy-data/);
});
test("MW8: OPEN is READ or WRITE|CREAT|EXCL with mode 0600, nothing else, whatever the caller passes", async () => {
  const { encodeRequest } = await load("sftpWire.mjs");
  const pathEnd = 9 + 4 + 2;
  const read = encodeRequest("open", 1, { path: "/x", pflags: 0x3a });
  assert.equal(read.readUInt32BE(pathEnd), 0x01, "pflags are READ and nothing else");
  assert.equal(read.readUInt32BE(pathEnd + 4), 0, "no attrs are sent with a read OPEN");
  assert.equal(read.length, pathEnd + 8);
  const create = encodeRequest("open", 1, { path: "/x", mode: "create", pflags: 0x1a });
  assert.equal(create.readUInt32BE(pathEnd), 0x2a, "WRITE|CREAT|EXCL");
  assert.deepEqual([create.readUInt32BE(pathEnd + 4), create.readUInt32BE(pathEnd + 8)], [0x4, 0o600]);
  assert.equal(create.length, pathEnd + 12);
  for (const mode of ["write", "truncate", "append", 0x1a, null]) {
    assert.throws(() => encodeRequest("open", 1, { path: "/x", mode }), TypeError, String(mode));
  }
});
test("MW9: a permission above 0o777, negative or fractional is refused by the encoder, so no request carries a setuid bit", async () => {
  const { encodeRequest } = await load("sftpWire.mjs");
  const handle = Buffer.from("h");
  for (const permissions of [0o4755, 0o2755, 0o1777, -1, 1.5, "0755", undefined]) {
    assert.throws(() => encodeRequest("fsetstat", 1, { handle, permissions }), TypeError, String(permissions));
    assert.throws(() => encodeRequest("mkdir", 1, { path: "/d", permissions }), TypeError, String(permissions));
  }
  const set = encodeRequest("fsetstat", 1, { handle, permissions: 0o755 });
  assert.deepEqual([set.readUInt32BE(9 + 5), set.readUInt32BE(9 + 9), set.length], [0x4, 0o755, 9 + 5 + 8]);
  const mkdir = encodeRequest("mkdir", 1, { path: "/d", permissions: 0o755 });
  assert.deepEqual([mkdir[4], mkdir.readUInt32BE(9 + 6), mkdir.readUInt32BE(9 + 10)], [14, 0x4, 0o755]);
  // R262: only Make private… keeps setgid and sticky, never past 0o7777, and never on a mkdir.
  const kept = encodeRequest("fsetstat", 1, { handle, permissions: 0o2755, keepSpecial: true });
  assert.equal(kept.readUInt32BE(9 + 9), 0o2755);
  for (const permissions of [0o10000, -1, 1.5]) assert.throws(() => encodeRequest("fsetstat", 1, { handle, permissions, keepSpecial: true }), TypeError);
  assert.throws(() => encodeRequest("mkdir", 1, { path: "/d", permissions: 0o2755, keepSpecial: true }), TypeError);
});
test("the write ops and the four extensions lay out the bodies OpenSSH reads", async () => {
  const { encodeRequest, Reader } = await load("sftpWire.mjs");
  const body = (name, args) => {
    const frame = encodeRequest(name, 9, args);
    const reader = new Reader(frame, 9);
    return { type: frame[4], reader };
  };
  const write = body("write", { handle: Buffer.from("hh"), offset: 2 ** 40, data: Buffer.from("abc") });
  assert.deepEqual([write.type, write.reader.bytes().toString(), write.reader.u64(), write.reader.bytes().toString(), write.reader.remaining], [6, "hh", 2 ** 40, "abc", 0]);
  const rename = body("rename", { from: "/a", to: "/b" });
  assert.deepEqual([rename.type, rename.reader.bytes().toString(), rename.reader.bytes().toString(), rename.reader.remaining], [18, "/a", "/b", 0]);
  for (const [name, args, rest] of [
    ["posix-rename", { from: "/a", to: "/b" }, ["/a", "/b"]],
    ["hardlink", { from: "/a", to: "/b" }, ["/a", "/b"]],
    ["fsync", { handle: Buffer.from("h") }, ["h"]],
    ["statvfs", { path: "/p" }, ["/p"]],
  ]) {
    const ext = body(name, args);
    assert.equal(ext.type, 200, name);
    assert.equal(ext.reader.bytes().toString(), `${name}@openssh.com`);
    assert.deepEqual(rest.map(() => ext.reader.bytes().toString()), rest);
    assert.equal(ext.reader.remaining, 0, name);
  }
  for (const name of ["remove", "rmdir"]) assert.equal(body(name, { path: "/p" }).type, name === "remove" ? 13 : 15);
  assert.equal(body("fstat", { handle: Buffer.from("h") }).type, 8);
});

test("MW5: attrs keep the owner's uid and gid, and a u64 past 2^53 reads as a BigInt where asked", async () => {
  const { readAttrs, Reader } = await load("sftpWire.mjs");
  const attrs = readAttrs(new Reader(Buffer.concat([u32(0x2 | 0x4), u32(1000), u32(1001), u32(0o100644)])));
  assert.deepEqual(attrs, { size: null, uid: 1000, gid: 1001, permissions: 0o100644, mtime: null });
  const big = new Reader(Buffer.alloc(8, 0xff));
  assert.equal(big.bigU64(), 2n ** 64n - 1n);
});

test("a good session lists, stats, reads and realpaths through the fake server", async () => {
  const { client, fatals, requests } = await fake();
  assert.equal((await client.ready).version, 3);
  assert.equal(await client.realpath("."), "/r");
  const listing = await client.list("/r");
  assert.deepEqual(listing.entries.map((e) => [e.name, e.kind]), [["a.txt", "file"], ["sub", "dir"]]);
  assert.deepEqual([listing.skipped, listing.truncated], [0, false]);
  assert.deepEqual(await client.stat("/r/a.txt"), { kind: "file", size: 15, mtimeMs: 1_700_000_000_000, uid: null, mode: 0o644 });
  assert.equal((await client.read("/r/a.txt", 6, 4)).toString(), "over");
  assert.equal((await client.read("/r/a.txt", 0, 1000)).toString(), "hello over sftp");
  assert.deepEqual(fatals, []);
  const opens = requests.filter((r) => r.op === "open");
  assert.ok(opens.every((r) => r.rest.readUInt32BE(0) === 0x01));
  assert.ok(requests.every((r) => ["init", "realpath", "opendir", "readdir", "close", "stat", "open", "read", "lstat"].includes(r.op)));
  client.close();
});

test("status codes map to the fs wire names and STAT refines what OpenSSH reports as missing", async () => {
  const codes = { "/denied": 3, "/fail": 4, "/lost": 7, "/unsupported": 8 };
  const { client } = await fake({ handlers: { stat: (req, send) => send(codes[req.text] ? reply.status(req.id, codes[req.text])
    : req.text === "/r" ? reply.attrs(req.id, { kind: "dir" }) : req.text === "/r/a.txt" ? reply.attrs(req.id, { kind: "file", size: 15 }) : reply.status(req.id, 2)) } });
  assert.equal(wire(await client.stat("/missing").catch((e) => e)), "NotFound");
  assert.equal(wire(await client.stat("/denied").catch((e) => e)), "PermissionDenied");
  assert.equal(wire(await client.stat("/fail").catch((e) => e)), "Io");
  assert.equal(wire(await client.stat("/lost").catch((e) => e)), "Interrupted");
  assert.equal(wire(await client.stat("/unsupported").catch((e) => e)), "Unsupported");
  assert.equal(wire(await client.list("/r/a.txt").catch((e) => e)), "NotADirectory");
  assert.equal(wire(await client.list("/nowhere").catch((e) => e)), "NotFound");
  assert.equal(wire(await client.read("/r", 0, 10).catch((e) => e)), "IsADirectory");
  assert.equal(wire(await client.read("/r/a.txt", 0, 17 * 1024 * 1024).catch((e) => e)), "TooLarge");
  assert.equal(wire(await client.stat("/r/a\0/../x").catch((e) => e)), "NotFound");
  client.close();
});

// MS1: every malformed frame is fatal: pending requests reject, onFatal fires once with the
// reason, nothing throws out of the stream handler.
const afterVersion = (bytes) => ({ init: (req, send) => { send(reply.version()); send(bytes); } });
const answerStat = (bytes) => ({ stat: (req, send) => send(bytes(req.id)) });
const FATAL_CASES = [
  { name: "length over 1 MiB, refused after its 4 length bytes", handlers: afterVersion(u32(2 ** 31)), reason: "protocol" },
  { name: "length under 5", handlers: afterVersion(Buffer.concat([u32(3), Buffer.from([101, 0, 0])])), reason: "protocol" },
  { name: "id-bearing packet under 9 bytes", answer: (id) => Buffer.concat([u32(5), Buffer.from([101]), u32(id)]), reason: "protocol" },
  { name: "reply type outside 101..105", answer: (id) => packet(200, u32(id), u32(0)), reason: "protocol" },
  { name: "a second VERSION", answer: () => reply.version(), reason: "protocol" },
  { name: "wrong reply type for the request", answer: (id) => reply.data(id, "x"), reason: "protocol" },
  { name: "truncated attrs body", answer: (id) => packet(105, u32(id), u32(0x1), Buffer.alloc(3)), reason: "protocol" },
  { name: "unknown attr flag", answer: (id) => packet(105, u32(id), u32(0x10), Buffer.alloc(16)), reason: "protocol" },
  { name: "size past 2^53", answer: (id) => packet(105, u32(id), u32(0x1), Buffer.alloc(8, 0xff)), reason: "protocol" },
  { name: "extended attr count past the body", answer: (id) => packet(105, u32(id), u32(0x80000000), u32(0xffffffff)), reason: "protocol" },
  { name: "first packet not a VERSION", handlers: { init: (req, send) => send(reply.status(0, 0)) }, reason: "no-sftp" },
  { name: "a shell banner before VERSION", handlers: { init: (req, send) => send(Buffer.from("Welcome to the box!\r\n")) }, reason: "no-sftp" },
  { name: "VERSION over 1 KiB", handlers: { init: (req, send) => send(reply.version([["x", "y".repeat(1100)]])) }, reason: "no-sftp" },
  { name: "VERSION other than 3", handlers: { init: (req, send) => send(packet(2, u32(2))) }, reason: "no-sftp" },
];

for (const c of FATAL_CASES) {
  test(`MS1 fatal: ${c.name}`, async () => {
    const { client, fatals } = await fake({ handlers: c.handlers ?? answerStat(c.answer) });
    const pending = client.stat("/r");
    assert.equal(wire(await pending.catch((e) => e)), "Interrupted");
    await tick();
    assert.deepEqual(fatals, [c.reason]);
    assert.equal(wire(await client.stat("/r").catch((e) => e)), "Interrupted", "a dead client answers at once");
  });
}

test("MS1 fatal: handle over 256 bytes, DATA longer than asked, NAME count past the body", async () => {
  const cases = [
    { open: (req, send) => send(reply.handle(req.id, Buffer.alloc(257, 1))), run: (c) => c.read("/r/a.txt", 0, 4) },
    { read: (req, send) => send(reply.data(req.id, Buffer.alloc(5))), run: (c) => c.read("/r/a.txt", 0, 4) },
    { readdir: (req, send) => send(packet(104, u32(req.id), u32(0xffffffff), str("a"))), run: (c) => c.list("/r") },
    { readdir: (req, send) => send(packet(104, u32(req.id), u32(1), str("a"), str(""), u32(0x1))), run: (c) => c.list("/r") },
    { realpath: (req, send) => send(reply.name(req.id, [{ name: "/a" }, { name: "/b" }])), run: (c) => c.realpath(".") },
  ];
  for (const { run, ...handlers } of cases) {
    const { client, fatals } = await fake({ handlers });
    assert.equal(wire(await run(client).catch((e) => e)), "Interrupted");
    assert.deepEqual(fatals, ["protocol"]);
  }
});

test("a 2 GiB length is refused before any body byte is buffered", async () => {
  const { client, fatals, toClient } = await fake({ handlers: { init: () => {} } });
  toClient.write(u32(2 ** 31));
  await tick();
  assert.deepEqual(fatals, ["no-sftp"]);
  assert.equal(wire(await client.ready.catch((e) => e)), "Interrupted");
});

test("unknown ids and a duplicate answer are dropped without a fault", async () => {
  let statId = 0;
  const handle = await fake({ handlers: { stat: (req) => { statId = req.id; } } });
  const pending = handle.client.stat("/r");
  while (!statId) await tick();
  handle.send(reply.attrs(statId + 99, { kind: "file" }));
  handle.send(reply.attrs(statId, { kind: "dir" }));
  handle.send(reply.attrs(statId, { kind: "file" }));
  assert.equal((await pending).kind, "dir");
  await tick();
  assert.deepEqual(handle.fatals, []);
  assert.equal((await handle.client.realpath(".")), "/r");
  handle.client.close();
});

test("names with '/', NUL, invalid UTF-8, over 255 bytes or empty are skipped and counted", async () => {
  const bad = ["a/b", "a\0b", Buffer.from([0xc3, 0x28]), "x".repeat(256), ""];
  const good = [".", "..", "ok.txt", "é".repeat(127)];
  const { client, fatals } = await fake({ handlers: { readdir: (() => { let done = false; return (req, send) => {
    if (done) return send(reply.status(req.id, 1));
    done = true;
    return send(reply.name(req.id, [...bad, ...good].map((name) => ({ name }))));
  }; })() } });
  const { entries, skipped, truncated } = await client.list("/r");
  assert.deepEqual(entries.map((e) => e.name), ["ok.txt", "é".repeat(127)]);
  assert.deepEqual([skipped, truncated], [bad.length, false]);
  assert.deepEqual(fatals, []);
  client.close();
});

test("endless READDIR pages stop at 10 000 entries with truncated, and close the handle", async () => {
  let page = 0;
  const handle = await fake({ handlers: { readdir: (req, send) => {
    page += 1;
    send(reply.name(req.id, Array.from({ length: 500 }, (_, i) => ({ name: `f${page}-${i}` }))));
  } } });
  const { entries, truncated } = await handle.client.list("/r");
  assert.equal(entries.length, 10_000);
  assert.equal(truncated, true);
  assert.equal(page, 20);
  await tick();
  assert.ok(handle.requests.some((r) => r.op === "close"));
  handle.client.close();
});

test("empty NAME pages forever end as truncated, not as an endless loop", async () => {
  const { client } = await fake({ limits: { maxEntries: 50 }, handlers: { readdir: (req, send) => send(reply.name(req.id, [])) } });
  assert.deepEqual(await client.list("/r"), { entries: [], skipped: 0, truncated: true });
  client.close();
});

test("a listing past the per-op byte budget is fatal", async () => {
  const { client, fatals } = await fake({ limits: { opBytes: 4096 }, handlers: { readdir: (req, send) =>
    send(reply.name(req.id, [{ name: "a", longname: "l".repeat(5000) }])) } });
  assert.equal(wire(await client.list("/r").catch((e) => e)), "Interrupted");
  assert.deepEqual(fatals, ["protocol"]);
});

test("frames split byte by byte still parse", async () => {
  const { createSftpClient } = await load("sftpClient.mjs");
  const { PassThrough } = require("node:stream");
  const input = new PassThrough();
  const output = new PassThrough();
  output.resume();
  const client = createSftpClient({ input, output, onFatal: assert.fail });
  const version = reply.version([["a", "b"], ["statvfs@openssh.com", "2"], ["posix-rename@openssh.com", "1"]]);
  for (const byte of version) { input.write(Buffer.from([byte])); await tick(); }
  assert.deepEqual((await client.ready).extensions, ["posix-rename", "statvfs"], "MW31: only the four known names are kept");
  client.close();
});

test("MS3: INIT then EOF rejects ready at once instead of hanging", async () => {
  const { client, fatals } = await fake({ handlers: { init: (_req, _send, toClient) => toClient.end() } });
  assert.equal(wire(await client.ready.catch((e) => e)), "Interrupted");
  assert.deepEqual(fatals, ["eof"]);
});

test("close rejects what is pending, ignores late replies and never calls onFatal", async () => {
  let statId = 0;
  const handle = await fake({ handlers: { stat: (req) => { statId = req.id; } } });
  const pending = handle.client.stat("/r");
  while (!statId) await tick();
  handle.client.close();
  assert.equal(wire(await pending.catch((e) => e)), "Interrupted");
  handle.send(reply.attrs(statId, { kind: "dir" }));
  handle.send(Buffer.from("garbage after close"));
  await tick();
  assert.deepEqual(handle.fatals, []);
  assert.equal(handle.fromClient.writableEnded, true);
});

test("integration: a real ssh child to a loopback sshd lists, stats and reads", { skip: sshdSkipReason() ?? false, timeout: 30_000 }, async (t) => {
  const { createSftpClient } = await load("sftpClient.mjs");
  const sshd = await startSshd();
  t.after(() => sshd.stop());
  const tree = path.join(sshd.dir, "tree");
  fs.mkdirSync(tree);
  fs.writeFileSync(path.join(tree, "hello.txt"), "hello over sftp\n");
  fs.writeFileSync(path.join(sshd.dir, "kh"), `asap-test ${sshd.hostKeyLine}\n`);
  const child = spawn("/usr/bin/ssh", [...sshd.identityArgs, "-s", "-T", "-o", "BatchMode=yes", "-o", "StrictHostKeyChecking=yes",
    "-o", `UserKnownHostsFile=${path.join(sshd.dir, "kh")}`, "-o", "HostKeyAlias=asap-test", "-p", String(sshd.port), "--", "127.0.0.1", "sftp"],
  { stdio: ["pipe", "pipe", "ignore"] });
  t.after(() => child.kill("SIGKILL"));
  const fatals = [];
  const client = createSftpClient({ input: child.stdout, output: child.stdin, onFatal: (r) => fatals.push(r) });
  assert.equal((await client.ready).version, 3);
  const listing = await client.list(tree);
  assert.deepEqual(listing.entries.map((e) => [e.name, e.kind]), [["hello.txt", "file"]]);
  assert.equal((await client.stat(path.join(tree, "hello.txt"))).size, 16);
  assert.equal((await client.read(path.join(tree, "hello.txt"), 6, 4)).toString(), "over");
  assert.equal(wire(await client.list(path.join(tree, "hello.txt")).catch((e) => e)), "NotADirectory");
  assert.equal(wire(await client.read(tree, 0, 1).catch((e) => e)), "IsADirectory");
  assert.equal(wire(await client.stat(path.join(tree, "nope")).catch((e) => e)), "NotFound");
  assert.equal(await client.realpath(tree), tree);
  client.close();
  await new Promise((resolve) => child.once("exit", resolve));
  assert.deepEqual(fatals, []);
});

// ADR 0113 BF38: a machine preview asset costs open, fstat on the handle, its READs and close; no
// separate stat. `admit` sees the handle's kind and size before any READ; false closes it unread.
test("readFile: open, fstat, READs, close and nothing else; admit refuses before any READ", async () => {
  const { client, requests } = await fake();
  const seen = [];
  const data = await client.readFile("/r/a.txt", { admit: (info) => { seen.push(info); return true; } });
  assert.equal(data.toString(), "hello over sftp");
  assert.deepEqual(seen, [{ kind: "file", size: 15 }]);
  assert.deepEqual(requests.filter((r) => r.op !== "init").map((r) => r.op), ["open", "fstat", "read", "close"]);
  requests.length = 0;
  assert.equal(await client.readFile("/r/a.txt", { admit: () => false }), null);
  assert.deepEqual(requests.map((r) => r.op), ["open", "fstat", "close"]);
  assert.equal(wire(await client.readFile("/r/missing").catch((e) => e)), "NotFound");
  client.close();
});

test("readFile: a size past maxRead is TooLarge before any READ, and `before` stops between READs", async () => {
  const big = { "/r": { kind: "dir" }, "/r/big": { kind: "file", data: Buffer.alloc(100_000, 1) } };
  const { client, requests } = await fake({ tree: big, limits: { maxRead: 50_000 } });
  assert.equal(wire(await client.readFile("/r/big").catch((e) => e)), "TooLarge");
  assert.equal(requests.filter((r) => r.op === "read").length, 0);
  client.close();
  const second = await fake({ tree: big });
  let reads = 0;
  const stop = new Error("stop");
  const outcome = await second.client.readFile("/r/big", { before: () => { reads += 1; if (reads > 1) throw stop; } }).catch((e) => e);
  assert.equal(outcome, stop);
  assert.equal(second.requests.filter((r) => r.op === "read").length, 1);
  assert.equal(second.requests.at(-1).op, "close", "the handle is closed after the stop");
  second.client.close();
});
