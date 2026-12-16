"use strict";
// A machine folder against this computer's fs-ops on the same tree, through real OpenSSH and a
// private loopback sshd: the Explorer must not tell the two apart. Where they do differ, a test
// below names the difference and asserts it, so a change on either side shows up here.
const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { startSshd, sshdSkipReason } = require("./support/sshd-fixture.js");
const { defer } = require("./support/defer.js");
const { writeNonUtf8Name, nonUtf8SkipReason } = require("./support/non-utf8-name.js");

const SKIP = { skip: sshdSkipReason() ?? false, timeout: 30_000 };
const CHILD_ENV = { PATH: process.env.PATH, HOME: process.env.HOME };
const BIG = crypto.randomBytes(100 * 1024);

function tree(t) {
  const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "asap-parity-")));
  defer(t, () => fs.rmSync(base, { recursive: true, force: true }));
  const root = path.join(base, "root");
  fs.mkdirSync(path.join(root, "a", "b"), { recursive: true });
  fs.mkdirSync(path.join(root, "empty"));
  fs.mkdirSync(path.join(base, "outside"));
  fs.writeFileSync(path.join(base, "outside", "secret.md"), "no");
  fs.writeFileSync(path.join(root, "a", "b", "deep.md"), "# deep\n");
  fs.writeFileSync(path.join(root, "big.bin"), BIG);
  fs.writeFileSync(path.join(root, "café ☕.md"), "unicode");
  fs.symlinkSync("a/b/deep.md", path.join(root, "link-file"));
  fs.symlinkSync("a", path.join(root, "link-dir"));
  fs.symlinkSync("../outside", path.join(root, "link-out"));
  fs.symlinkSync("missing", path.join(root, "dangling"));
  writeNonUtf8Name(root, [0xff, 0xfe]);
  return root;
}

async function world(t) {
  const sshd = await startSshd();
  defer(t, () => sshd.stop());
  const { createMachineLink } = await import("../native/machineLink.mjs");
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "asap-parity-data-"));
  defer(t, () => fs.rmSync(dataDir, { recursive: true, force: true }));
  const machine = { id: "m1", ssh: { user: os.userInfo().username, port: sshd.port, routes: [{ id: "r1", name: "Route r1", host: "127.0.0.1" }], hostKeys: [sshd.hostKeyLine] } };
  const link = createMachineLink({ machine, dataDir, env: CHILD_ENV, extraArgs: sshd.identityArgs });
  defer(t, () => link.stop());
  const local = await import("../native/.generated/hostfs/fs-ops.mjs");
  const remote = await import("../native/remoteFsOps.mjs");
  const root = tree(t);
  const calls = (op, request) => [
    local[op](root, request.rel, request.offset, request.length),
    // The sshd runs as this user, so the link's uid is ours: stat's readOnly then matches the local answer.
    link.run((client) => remote[op](client, root, request, process.getuid())),
  ];
  return { both: (op, request) => Promise.all(calls(op, request)), calls };
}

const codes = (w, op, request) => Promise.allSettled(w.calls(op, request))
  .then((settled) => settled.map((r) => (r.status === "fulfilled" ? "ok" : r.reason?.wireCode ?? String(r.reason))));
const withoutSkipped = (listing) => ({ ...listing, entries: listing.entries.filter((e) => !e.name.includes("�")) });

test("PARITY: list answers the same entries and kinds for nested, empty and linked folders", SKIP, async (t) => {
  const w = await world(t);
  for (const rel of ["a", "a/b", "empty", "link-dir"]) {
    const [mine, theirs] = await w.both("list", { rel });
    assert.deepEqual(theirs, mine, rel);
  }
  const [mine, theirs] = await w.both("list", { rel: "" });
  assert.deepEqual(theirs, withoutSkipped(mine));
  assert.deepEqual(theirs.entries.map((e) => `${e.name}:${e.kind}`), [
    "a:dir", "big.bin:file", "café ☕.md:file", "dangling:symlink", "empty:dir", "link-dir:dir", "link-file:file", "link-out:symlink",
  ]);
});

test("PARITY difference: a name that is not UTF-8 is listed locally as U+FFFD and skipped on a machine", { ...SKIP, skip: SKIP.skip || nonUtf8SkipReason() }, async (t) => {
  const w = await world(t);
  const [mine, theirs] = await w.both("list", { rel: "" });
  assert.equal(mine.entries.filter((e) => e.name.includes("�")).length, 1);
  assert.equal(theirs.entries.filter((e) => e.name.includes("�")).length, 0);
});

test("PARITY: stat answers kind and size alike, and the same mtime to the whole second", SKIP, async (t) => {
  const w = await world(t);
  for (const rel of ["", "a", "big.bin", "café ☕.md", "link-file", "link-dir"]) {
    const [mine, theirs] = await w.both("stat", { rel });
    assert.deepEqual({ ...theirs, mtimeMs: 0 }, { ...mine, mtimeMs: 0 }, rel);
    assert.equal(theirs.mtimeMs, Math.floor(mine.mtimeMs / 1000) * 1000, rel);
  }
});

test("PARITY: read ranges across a 32 KiB chunk, past the end and of zero length answer the same bytes", SKIP, async (t) => {
  const w = await world(t);
  const ranges = [[0, BIG.length], [30_000, 40_000], [BIG.length - 5, 100], [BIG.length + 10, 10], [500, 0], [0, 7]];
  for (const [offset, length] of ranges) {
    const [mine, theirs] = await w.both("read", { rel: "big.bin", offset, length });
    assert.deepEqual({ ...theirs, mtimeMs: 0 }, { ...mine, mtimeMs: 0 }, `${offset}+${length}`);
  }
  const [, whole] = await w.both("read", { rel: "big.bin", offset: 0, length: BIG.length });
  assert.ok(Buffer.from(whole.data, "base64").equals(BIG));
  const [mine, theirs] = await w.both("read", { rel: "link-file", offset: 0, length: 100 });
  assert.deepEqual({ ...theirs, mtimeMs: 0 }, { ...mine, mtimeMs: 0 });
});

test("PARITY: missing, not-a-directory, is-a-directory, outside and dangling answer the same codes", SKIP, async (t) => {
  const w = await world(t);
  const cases = [
    ["list", { rel: "nope" }, "NotFound"],
    ["stat", { rel: "nope" }, "NotFound"],
    ["read", { rel: "nope", offset: 0, length: 1 }, "NotFound"],
    ["list", { rel: "big.bin" }, "NotADirectory"],
    ["list", { rel: "link-file" }, "NotADirectory"],
    ["read", { rel: "a", offset: 0, length: 1 }, "IsADirectory"],
    ["read", { rel: "link-dir", offset: 0, length: 1 }, "IsADirectory"],
    ["list", { rel: "link-out" }, "PermissionDenied"],
    ["read", { rel: "link-out/secret.md", offset: 0, length: 1 }, "PermissionDenied"],
    ["stat", { rel: "dangling" }, "NotFound"],
    ["list", { rel: "../outside" }, "PermissionDenied"],
  ];
  for (const [op, request, code] of cases) {
    assert.deepEqual(await codes(w, op, request), [code, code], `${op} ${request.rel}`);
  }
});
