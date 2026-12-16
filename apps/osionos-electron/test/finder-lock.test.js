"use strict";
// Make writable… on a Finder-locked file (ruling R260 on asap #260): the flag parser, the unlock order and
// its swap check run everywhere with a fake lock; the real uchg path runs on macOS only.
const { describe, it, beforeEach, afterEach } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { execFileSync } = require("node:child_process");
const { pathToFileURL } = require("node:url");

const load = (name) => import(pathToFileURL(path.join(__dirname, "..", "native", name)).href);
const mode = (file) => fs.statSync(file).mode & 0o7777;

it("R260 counts only uchg as a lock the owner may lift", async () => {
  const { onlyFinderLock } = await load("finderLock.mjs");
  for (const hex of ["2", "8002", "0002"]) assert.equal(onlyFinderLock(hex), true, hex);
  for (const hex of ["0", "6", "20002", "40002", "80002", "100002", "82", "", "zz", "123456789", "2\n"]) assert.equal(onlyFinderLock(hex), false, JSON.stringify(hex));
});

it("R260 runs the system tools only on an absolute path", async () => {
  const { finderLocks } = await load("finderLock.mjs");
  await assert.rejects(finderLocks.isLocked("-h"), TypeError);
  await assert.rejects(finderLocks.set("a", false), TypeError);
});

describe("R260 unlock order with a fake lock", { skip: process.platform === "win32" && "no POSIX modes" }, () => {
  let dir, entry, calls, locks, changeOwnerWrite;
  beforeEach(async () => {
    ({ changeOwnerWrite } = await load("hostFsMode.mjs"));
    dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "finder-lock-")));
    entry = path.join(dir, "a");
    fs.writeFileSync(entry, "x", { mode: 0o644 });
    calls = [];
    locks = { set: async (at, locked) => { calls.push([path.basename(at), locked]); } };
  });
  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));
  const lift = (verify) => changeOwnerWrite(entry, { lift: true, expect: fs.lstatSync(entry), locked: true, locks, verify });

  it("unlocks before any chmod and leaves a present owner bit alone", async () => {
    assert.deepEqual(await lift(async () => false), { readOnly: false });
    assert.deepEqual(calls, [["a", false]]);
    assert.equal(mode(entry), 0o644);
  });

  it("locks again and takes the mode back when the file is still read-only", async () => {
    fs.chmodSync(entry, 0o444);
    await assert.rejects(lift(async () => true), { wireCode: "PermissionDenied" });
    assert.deepEqual(calls, [["a", false], ["a", true]]);
    assert.equal(mode(entry), 0o444);
  });

  it("answers Conflict and changes no mode when the name is another file once unlocked", async () => {
    fs.chmodSync(entry, 0o444);
    const expect = fs.lstatSync(entry);
    locks.set = async (at, locked) => {
      calls.push([path.basename(at), locked]);
      fs.writeFileSync(path.join(dir, "b"), "y", { mode: 0o444 });
      fs.renameSync(path.join(dir, "b"), at);
    };
    await assert.rejects(changeOwnerWrite(entry, { lift: true, expect, locked: true, locks, verify: async () => false }), { wireCode: "Conflict" });
    assert.deepEqual(calls, [["a", false]]);
    assert.equal(mode(entry), 0o444);
  });
});

describe("R260 on a real Finder lock", { skip: process.platform !== "darwin" && "uchg is macOS only" }, () => {
  let dir, entry, liftCause, changeOwnerWrite, finderLocks;
  const flags = () => execFileSync("/usr/bin/stat", ["-f", "%Xf", entry], { encoding: "utf8" }).trim();
  const options = () => ({ platform: "darwin", uid: process.getuid(), entry, rel: "locked.txt", isReadOnly: async () => true, locks: finderLocks });
  beforeEach(async () => {
    ({ liftCause, changeOwnerWrite } = await load("hostFsMode.mjs"));
    ({ finderLocks } = await load("finderLock.mjs"));
    dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "finder-lock-")));
    fs.chmodSync(dir, 0o700);
    entry = path.join(dir, "locked.txt");
    fs.writeFileSync(entry, "x", { mode: 0o644 });
    execFileSync("/usr/bin/chflags", ["uchg", entry]);
  });
  afterEach(() => {
    execFileSync("/usr/bin/chflags", ["-R", "nouchg,nouappnd", dir]);
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("offers the unlock, which clears uchg and lets the file be written", async () => {
    assert.equal(flags(), "2");
    assert.equal(await liftCause(options()), "locked");
    const result = await changeOwnerWrite(entry, { lift: true, expect: fs.lstatSync(entry), locked: true, locks: finderLocks, verify: async () => false });
    assert.deepEqual(result, { readOnly: false });
    assert.equal(flags(), "0");
    fs.writeFileSync(entry, "saved");
    assert.equal(fs.readFileSync(entry, "utf8"), "saved");
  });

  it("unlocks and adds the owner bit when both stop the write", async () => {
    execFileSync("/usr/bin/chflags", ["nouchg", entry]);
    fs.chmodSync(entry, 0o444);
    execFileSync("/usr/bin/chflags", ["uchg", entry]);
    assert.equal(await liftCause(options()), "locked");
    await changeOwnerWrite(entry, { lift: true, expect: fs.lstatSync(entry), locked: true, locks: finderLocks, verify: async () => false });
    assert.deepEqual([flags(), mode(entry)], ["0", 0o644]);
  });

  it("refuses an append-only lock and a folder other accounts can write", async () => {
    execFileSync("/usr/bin/chflags", ["uappnd", entry]);
    assert.equal(await liftCause(options()), false);
    execFileSync("/usr/bin/chflags", ["nouappnd", entry]);
    fs.chmodSync(dir, 0o775);
    assert.equal(await liftCause(options()), false);
  });
});
