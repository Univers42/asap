"use strict";
// The write key line an owner pastes (groot ruling machines-writes MW16), held against a private
// loopback sshd that forces it: every request a save, create, rename, mkdir or delete sends still
// works, and SYMLINK, SETSTAT and copy-data are refused by the server, not merely never sent.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { spawn } = require("node:child_process");
const { pathToFileURL } = require("node:url");
const { packet, u32, str } = require("./support/fake-sftp-server.js");
const { startSshd, sshdSkipReason } = require("./support/sshd-fixture.js");

const load = (name) => import(pathToFileURL(path.join(__dirname, "..", "native", name)).href);
const skip = sshdSkipReason() ?? false;

// The ruling's list, letter for letter; the renderer must show exactly this command.
const COMMAND = 'command="internal-sftp -p open,close,read,write,lstat,stat,fstat,fsetstat,opendir,readdir,realpath,mkdir,remove,rmdir,rename,posix-rename,fsync,hardlink,statvfs"';
const KEY_OPTIONS = `restrict,${COMMAND}`;
const RENDERER_LINE = path.join(__dirname, "..", "..", "osionos", "app", "src", "features", "machines", "model", "machineKeyLine.ts");
const rendererSkip = fs.existsSync(RENDERER_LINE) ? false : "the renderer checkout is not linked at apps/osionos/app";

test("MW16: the renderer's key line is the ruling's -p list with no copy-data, and says it can change any file", { skip: rendererSkip }, () => {
  const source = fs.readFileSync(RENDERER_LINE, "utf8");
  assert.ok(source.includes(COMMAND), "the write key options carry the ruling's exact -p list");
  const list = COMMAND.match(/-p ([a-z,-]+)/)[1].split(",");
  assert.equal(list.includes("copy-data"), false);
  assert.equal(list.includes("symlink") || list.includes("setstat"), false);
  assert.match(source, /change any file your account can/);
  assert.doesNotMatch(source, /limited to (the|this|that) folder/i);
});

function sshChild(t, sshd) {
  fs.writeFileSync(path.join(sshd.dir, "kh"), `asap-test ${sshd.hostKeyLine}\n`);
  const child = spawn("/usr/bin/ssh", [...sshd.identityArgs, "-s", "-T", "-o", "BatchMode=yes", "-o", "StrictHostKeyChecking=yes",
    "-o", `UserKnownHostsFile=${path.join(sshd.dir, "kh")}`, "-o", "HostKeyAlias=asap-test", "-p", String(sshd.port), "--", "127.0.0.1", "sftp"],
  { stdio: ["pipe", "pipe", "ignore"] });
  t.after(() => child.kill("SIGKILL"));
  return child;
}

// A bare SFTP v3 caller for the requests the client deliberately has no method for.
function rawCaller(child) {
  let buffered = Buffer.alloc(0);
  const waiting = [];
  child.stdout.on("data", (chunk) => {
    buffered = Buffer.concat([buffered, chunk]);
    while (buffered.length >= 4 && buffered.length >= 4 + buffered.readUInt32BE(0)) {
      const length = buffered.readUInt32BE(0);
      waiting.shift()?.(buffered.subarray(4, 4 + length));
      buffered = buffered.subarray(4 + length);
    }
  });
  const next = () => new Promise((resolve) => waiting.push(resolve));
  return async (type, ...parts) => {
    const answer = next();
    child.stdin.write(packet(type, ...parts));
    return answer;
  };
}
const statusOf = (body) => (body[0] === 101 ? body.readUInt32BE(5) : `type ${body[0]}`);

test("MW16: under the forced line, SYMLINK, SETSTAT and copy-data are refused and leave the tree as it was", { skip, timeout: 30_000 }, async (t) => {
  const sshd = await startSshd({ keyOptions: KEY_OPTIONS });
  t.after(() => sshd.stop());
  const tree = path.join(sshd.dir, "tree");
  fs.mkdirSync(tree);
  fs.writeFileSync(path.join(tree, "f"), "x");
  fs.chmodSync(path.join(tree, "f"), 0o644);
  const call = rawCaller(sshChild(t, sshd));
  assert.equal((await call(1, u32(3)))[0], 2, "VERSION");
  const symlink = await call(20, u32(1), str("/etc"), str(path.join(tree, "l")));
  const setstat = await call(9, u32(2), str(path.join(tree, "f")), u32(0x4), u32(0o777));
  const copy = await call(200, u32(3), str("copy-data"), str("h"), Buffer.alloc(16), str("h"), Buffer.alloc(8));
  for (const [name, body] of [["SYMLINK", symlink], ["SETSTAT", setstat], ["copy-data", copy]]) assert.notEqual(statusOf(body), 0, name);
  assert.equal(fs.existsSync(path.join(tree, "l")), false);
  assert.equal(fs.statSync(path.join(tree, "f")).mode & 0o7777, 0o644);
});

test("MW16: under the forced line, every request a save, create, rename, mkdir and delete sends still works", { skip, timeout: 30_000 }, async (t) => {
  const { createSftpClient } = await load("sftpClient.mjs");
  const sshd = await startSshd({ keyOptions: KEY_OPTIONS });
  t.after(() => sshd.stop());
  const tree = path.join(sshd.dir, "tree");
  fs.mkdirSync(tree);
  const child = sshChild(t, sshd);
  const client = createSftpClient({ input: child.stdout, output: child.stdin, onFatal: assert.fail });
  const { extensions } = await client.ready;
  for (const name of ["posix-rename", "hardlink", "fsync", "statvfs"]) assert.ok(extensions.includes(name), name);
  const at = (name) => path.join(tree, name);
  const handle = await client.createExclusive(at(".osionos-0.tmp"));
  await client.writeAll(handle, Buffer.from("saved"));
  await client.setMode(handle, 0o644);
  assert.equal(await client.fsync(handle), true);
  assert.equal((await client.inspectHandle(handle)).size, 5);
  await client.closeHandle(handle);
  await client.hardlink(at(".osionos-0.tmp"), at("a.md"));
  await client.remove(at(".osionos-0.tmp"));
  await client.posixRename(at("a.md"), at("b.md"));
  await client.rename(at("b.md"), at("c.md"));
  await client.mkdir(at("d"), 0o755);
  assert.equal(typeof (await client.freeBytes(tree)), "number");
  assert.deepEqual((await client.list(tree)).entries.map((entry) => entry.name).sort(), ["c.md", "d"]);
  assert.equal((await client.read(at("c.md"), 0, 5)).toString(), "saved");
  assert.equal((await client.inspect(at("c.md"))).mode & 0o7777, 0o644);
  await client.rmdir(at("d"));
  await client.remove(at("c.md"));
  assert.equal(await client.realpath(tree), tree);
  assert.deepEqual(fs.readdirSync(tree), []);
  client.close();
});
