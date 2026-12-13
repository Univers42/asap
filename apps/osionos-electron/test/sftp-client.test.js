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

test("MS2: the encoder emits only the nine phase-1 opcodes and OPEN only ever asks for read", async () => {
  const { ENCODABLE, encodeRequest, encodeInit, REQUEST } = await load("sftpWire.mjs");
  assert.deepEqual([...ENCODABLE].sort(), ["close", "lstat", "open", "opendir", "read", "readdir", "realpath", "stat"]);
  assert.deepEqual(Object.values(REQUEST).sort((a, b) => a - b), [1, 3, 4, 5, 7, 11, 12, 16, 17]);
  assert.equal(encodeInit()[4], 1);
  const args = { path: "/x", handle: Buffer.from("h"), offset: 0, length: 1, pflags: 0x3a, flags: 0xff };
  for (const name of ENCODABLE) assert.equal(encodeRequest(name, 7, args)[4], REQUEST[name]);
  for (const name of ["write", "remove", "rename", "mkdir", "rmdir", "setstat", "fsetstat", "symlink", "extended", "init", "__proto__", "toString"]) {
    assert.throws(() => encodeRequest(name, 1, args), /no encoder/, name);
  }
  const open = encodeRequest("open", 1, args);
  const pathEnd = 9 + 4 + 2;
  assert.equal(open.readUInt32BE(pathEnd), 0x01, "pflags are READ and nothing else, whatever the caller passes");
  assert.equal(open.readUInt32BE(pathEnd + 4), 0, "no attrs are sent with OPEN");
  assert.equal(open.length, pathEnd + 8);
});

test("a good session lists, stats, reads and realpaths through the fake server", async () => {
  const { client, fatals, requests } = await fake();
  assert.equal((await client.ready).version, 3);
  assert.equal(await client.realpath("."), "/r");
  const listing = await client.list("/r");
  assert.deepEqual(listing.entries.map((e) => [e.name, e.kind]), [["a.txt", "file"], ["sub", "dir"]]);
  assert.deepEqual([listing.skipped, listing.truncated], [0, false]);
  assert.deepEqual(await client.stat("/r/a.txt"), { kind: "file", size: 15, mtimeMs: 1_700_000_000_000 });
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
  for (const byte of reply.version([["a", "b"]])) { input.write(Buffer.from([byte])); await tick(); }
  assert.deepEqual((await client.ready).extensions, { a: "b" });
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
