"use strict";

const { describe, it, beforeEach, afterEach } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const { fakeRoots } = require("./fake-roots");
const { writableBox, askOver } = require("../desktop-files-host");

const root = "a".repeat(16);
const request = { root, rel: "a" };
const mode = (file) => fs.statSync(file).mode & 0o7777;
const unsupported = { error: "Unsupported" };
const session = { scope: null };

for (const [platform, uid] of [["win32", 1000], ["linux", 0]]) {
  it("does no filesystem work on " + platform + " with uid " + uid, async (t) => {
    const { createModeOps } = await import("../native/hostFsModeOps.mjs");
    const editable = t.mock.fn();
    const ops = createModeOps({ platform, uid, editable });
    assert.deepEqual(await ops.unlockable(session, request), { ok: true, unlockable: false });
    assert.deepEqual(await ops.makeFileWritable(session, request), unsupported);
    assert.deepEqual(await ops.makeFileReadOnly(session, request), unsupported);
    assert.equal(editable.mock.callCount(), 0);
  });
}

it("routes only a machine root's unlockable, makeFileWritable and makePrivate to the machine side (R261, R265)", async (t) => {
  const { createFsSessions } = await import("../native/hostFsSessions.mjs");
  const route = t.mock.fn(async () => ({ ok: true, routed: true }));
  const owned = new Set(["unlockable", "makeFileWritable", "makePrivate"]);
  const machines = () => ({ scope: () => true, machineOf: () => "m", open() {}, close() {}, route, ownsModeOp: (req) => owned.has(req.op) });
  const sessions = createFsSessions({ machines, isLive: () => true });
  t.after(() => sessions.closeAll());
  const id = sessions.hello("frame", "m");
  for (const op of owned) assert.deepEqual(await sessions.call(id, "frame", { op, ...request }), { ok: true, routed: true });
  assert.deepEqual(await sessions.call(id, "frame", { op: "makeFileReadOnly", ...request }), unsupported);
  assert.equal(route.mock.callCount(), owned.size);
});

describe("local permission requests", { skip: process.platform === "win32" }, () => {
  let dir, file, roots, open, sessions, boxes, createModeOps;
  beforeEach(async () => {
    const { createFsSessions } = await import("../native/hostFsSessions.mjs");
    ({ createModeOps } = await import("../native/hostFsModeOps.mjs"));
    dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "mode-ops-")));
    file = path.join(dir, "a");
    fs.writeFileSync(file, "", { mode: 0o444 });
    roots = fakeRoots({ [root]: dir }, { label: () => "Notes" });
    boxes = [];
    open = (extra = {}) => {
      sessions = createFsSessions({
        roots, platform: "linux", isFocused: () => true, isLive: () => true,
        confirmWritable: (box) => { boxes.push(box); return true; }, ...extra,
      });
      const id = sessions.hello("frame");
      return (op, rel = "a") => sessions.call(id, "frame", { root, rel, op });
    };
  });
  afterEach(() => {
    sessions?.closeAll();
    sessions = null;
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("offers a boolean, locks without a box and asks once to lift", async () => {
    const call = open();
    assert.deepEqual(await call("unlockable"), { ok: true, unlockable: true });
    assert.deepEqual(await call("makeFileWritable"), { ok: true, readOnly: false });
    assert.equal(mode(file), 0o644);
    assert.deepEqual(await call("unlockable"), { ok: true, unlockable: false });
    assert.deepEqual(await call("makeFileReadOnly"), { ok: true, readOnly: true });
    assert.equal(mode(file), 0o444);
    assert.deepEqual(boxes, [{ label: "Notes", name: "a" }]);
  });

  it("defaults to Cancel and leaves the mode unchanged", async () => {
    const dialog = { showMessageBox(win, box) { boxes.push(box); return { response: 0 }; } };
    const call = open({ confirmWritable: (info) => askOver(dialog, {}, writableBox(info)) });
    assert.deepEqual(await call("makeFileWritable"), { ok: true, changed: false });
    const [box] = boxes;
    assert.deepEqual(box.buttons, ["Cancel", "Make writable"]);
    assert.equal(box.defaultId, 0);
    assert.equal(box.cancelId, 0);
    assert.equal(box.noLink, true);
    assert.equal(box.message, "Make “a” writable?");
    assert.ok(box.detail.includes("Notes"));
    assert.ok(box.detail.includes("This adds write permission for you. Other programs you run can change this file too."));
    assert.equal(mode(file), 0o444);
  });

  it("leaves a refused box untouched", async () => {
    const call = open({ isFocused: () => false });
    assert.deepEqual(await call("makeFileWritable"), { error: "Interrupted" });
    assert.equal(mode(file), 0o444);
    assert.deepEqual(boxes, []);
  });

  it("rejects replacement during confirmation", async () => {
    const old = path.join(dir, "old");
    const replacement = path.join(dir, "replacement");
    fs.writeFileSync(replacement, "", { mode: 0o444 });
    const call = open({ confirmWritable() {
      fs.renameSync(file, old);
      fs.renameSync(replacement, file);
      return true;
    } });
    assert.deepEqual(await call("makeFileWritable"), { error: "Conflict" });
    assert.equal(mode(old), 0o444);
    assert.equal(mode(file), 0o444);
  });

  it("refuses a change of mode during confirmation", async () => {
    const call = open({ confirmWritable: () => { fs.chmodSync(file, 0o400); return true; } });
    assert.deepEqual(await call("makeFileWritable"), { error: "Conflict" });
    assert.equal(mode(file), 0o400);
  });

  it("protects a workspace page before either operation", async () => {
    const ops = createModeOps(deps({ spaces: { refusesSave: () => true } }));
    assert.deepEqual(await ops.unlockable(session, request), { ok: true, unlockable: false });
    assert.deepEqual(await ops.makeFileWritable(session, request), { error: "ReadOnly" });
    fs.chmodSync(file, 0o644);
    assert.deepEqual(await ops.makeFileReadOnly(session, request), { error: "ReadOnly" });
    assert.equal(mode(file), 0o644);
  });

  it("checks the grant again after the box", async () => {
    const call = open({ confirmWritable: () => { roots.held.add(root); return true; } });
    assert.deepEqual(await call("makeFileWritable"), { error: "ReadOnly" });
    assert.equal(mode(file), 0o444);
    // L3: the button stays while edits are off; its press answers ReadOnly, so the page asks Allow edits… first.
    assert.deepEqual(await call("unlockable"), { ok: true, unlockable: true });
    assert.deepEqual(await call("makeFileWritable"), { error: "ReadOnly" });
    assert.equal(mode(file), 0o444);
    fs.chmodSync(file, 0o644);
    assert.deepEqual(await call("makeFileReadOnly"), { error: "ReadOnly" });
    assert.equal(mode(file), 0o644);
  });

  it("protects .git by name and through a folder link", async () => {
    fs.mkdirSync(path.join(dir, ".git"));
    fs.symlinkSync(".git", path.join(dir, "alias"));
    const call = open();
    for (const [name, bits, op] of [["config", 0o444, "makeFileWritable"], ["index", 0o644, "makeFileReadOnly"]]) {
      const target = path.join(dir, ".git", name);
      fs.writeFileSync(target, "", { mode: bits });
      for (const prefix of [".git/", "alias/"]) assert.deepEqual(await call(op, prefix + name), { error: "ReadOnly" });
      assert.equal(mode(target), bits);
    }
    assert.deepEqual(boxes, []);
  });

  for (const name of [".ssh/config", ".npmrc", ".envrc"]) {
    it("requires sensitive approval first for " + name, async () => {
      const target = path.join(dir, name);
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target, "", { mode: 0o444 });
      const call = open({ confirmSensitive: () => false });
      assert.deepEqual(await call("makeFileWritable", name), { error: "PermissionDenied" });
      assert.equal(mode(target), 0o444);
      fs.chmodSync(target, 0o644);
      assert.deepEqual(await call("makeFileReadOnly", name), { error: "PermissionDenied" });
      assert.equal(mode(target), 0o644);
      assert.deepEqual(boxes, []);
    });
  }

  it("asks once per sensitive pattern even through a folder alias", async () => {
    fs.mkdirSync(path.join(dir, ".ssh"));
    fs.symlinkSync(".ssh", path.join(dir, "alias"));
    const call = open({ confirmSensitive: (box) => { boxes.push(box); return true; } });
    for (const name of ["config", "other"]) {
      fs.writeFileSync(path.join(dir, ".ssh", name), "", { mode: 0o644 });
      assert.deepEqual(await call("makeFileReadOnly", "alias/" + name), { ok: true, readOnly: true });
    }
    assert.deepEqual(boxes, [{ label: "Notes", name: ".ssh/config" }]);
  });

  it("limits a concurrent burst per session for exactly sixty seconds", async () => {
    let time = 0;
    const call = open({ monotonic: () => time });
    const files = Array.from({ length: 100 }, (_, i) => path.join(dir, String(i)));
    for (const target of files) fs.writeFileSync(target, "", { mode: 0o644 });
    const results = await Promise.allSettled(files.map((target) => call("makeFileReadOnly", path.basename(target))));
    assert.equal(results.filter((item) => item.value?.readOnly).length, 20);
    assert.equal(results.filter((item) => item.reason?.status === 429).length, 80);
    files.forEach((target, i) => assert.equal(mode(target), results[i].reason ? 0o644 : 0o444));
    time = 59999;
    fs.chmodSync(file, 0o644);
    await assert.rejects(call("makeFileReadOnly"), { status: 429 });
    time++;
    assert.deepEqual(await call("makeFileReadOnly"), { ok: true, readOnly: true });
  });

  function deps(extra) {
    return {
      roots, platform: "linux", spaces: { refusesSave: () => false },
      editable: async () => dir, sensitiveRefusal: async () => null,
      inOneBox: async (ask) => ({ answer: await ask() }), confirmWritable: () => true,
      enqueue: async (_, task) => ({ ok: true, ...await task() }),
      inTurnFile: (_, task) => task(), ...extra,
    };
  }

  for (const [code, error] of [["EPERM", "PermissionDenied"], ["EROFS", "ReadOnly"], ["ENOENT", "NotFound"], ["ELOOP", "Loop"]]) {
    it("rolls back and strips the path on verify " + code, async () => {
      let checks = 0;
      const ops = createModeOps(deps({ isReadOnly() {
        if (++checks < 3) return true;
        throw Object.assign(new Error(file), { code });
      } }));
      assert.deepEqual(await ops.makeFileWritable(session, request), { error });
      assert.equal(checks, 3);
      assert.equal(mode(file), 0o444);
    });
  }

  it("waits behind a save on the same landing", async () => {
    const { createEditOps } = await import("../native/hostFsEdits.mjs");
    const started = Promise.withResolvers();
    const release = Promise.withResolvers();
    const queued = Promise.withResolvers();
    const edits = createEditOps(deps({ ops: { save: () => { started.resolve(); return release.promise; } } }));
    const current = { ...session, confirmed: new Set(), saves: {
      take: () => ({ commit: { rel: "a", bytes: Buffer.alloc(0) } }), drop() {},
    } };
    const save = edits.write(current, { ...request, expect: "a".repeat(64), overwrite: true, create: false });
    await started.promise;
    let entered = false;
    const ops = createModeOps(deps({ inTurnFile(key, task) {
      queued.resolve();
      return edits.inTurnFile(key, () => { entered = true; return task(); });
    } }));
    const lift = ops.makeFileWritable(current, request);
    await queued.promise;
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(entered, false);
    assert.equal(mode(file), 0o444);
    release.resolve();
    assert.deepEqual(await save, { ok: true, saved: 0 });
    assert.deepEqual(await lift, { ok: true, readOnly: false });
    assert.equal(entered, true);
  });
});
