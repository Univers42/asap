"use strict";
// A drag from one frame dropped on another (groot ruling machines-writes Amendment 3, MW69-MW76): the
// source frame names what it drags to main under a nonce, the target hands back only that nonce, and
// main re-checks both ends and runs the one transfer path paste uses.
const { describe, it, beforeEach, after } = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const fs = require("node:fs");
const { pasteRig, ID_A, ID_B } = require("./paste-rig");

const made = [];
after(() => { for (const dir of made) fs.rmSync(dir, { recursive: true, force: true }); });
const nonce = () => crypto.randomBytes(16).toString("hex");

describe("Drag and drop between frames (MW69-MW76)", { skip: process.platform === "win32" && "Windows is off this round (LF23)" }, () => {
  let rig, source, target, dead;
  const begin = (rel, root = ID_A, token = nonce()) => source.call({ op: "dragBegin", nonce: token, root, rel }).then((answer) => ({ answer, token }));
  const drop = (token, mode = "cut", root = ID_B, toDir = "") => target.call({ op: "dropTransfer", token, root, toDir, mode });

  beforeEach(async () => {
    rig = await pasteRig(made);
    rig.write(ID_A, "x.txt", "hello");
    rig.write(ID_A, "dir/sub/b.txt", "bb");
    openWindow();
  });

  function openWindow() {
    dead = new Set();
    source = rig.window({ isLive: (key) => !dead.has(key) });
    const id = source.sessions.hello("1:2");
    target = { call: (request) => source.sessions.call(id, "1:2", request) };
  }

  it("MW70 a copy lands in the target and the source stays", async () => {
    const { answer, token } = await begin("x.txt");
    assert.deepEqual(answer, { ok: true });
    assert.deepEqual(await drop(token, "copy"), { ok: true, pasted: true, rel: "x.txt", kept: [] });
    assert.equal(rig.read(ID_B, "x.txt"), "hello");
    assert.equal(rig.read(ID_A, "x.txt"), "hello");
    assert.equal(rig.boxes.length, 1, "main's own box words it");
  });

  it("MW48 a cut is the default and takes the source away", async () => {
    const { token } = await begin("x.txt");
    assert.equal((await drop(token)).pasted, true);
    assert.equal(rig.has(ID_A, "x.txt"), false);
    assert.equal(rig.read(ID_B, "x.txt"), "hello");
  });

  it("MW70 a cut inside one root is the folder move, and the clipboard is left alone", async () => {
    assert.deepEqual(await source.call({ op: "clip", root: ID_A, rel: "x.txt", mode: "copy" }), { ok: true });
    const { token } = await begin("dir/sub/b.txt");
    assert.deepEqual(await drop(token, "cut", ID_A, ""), { ok: true, pasted: true, rel: "b.txt", from: "dir/sub/b.txt", kept: [] });
    assert.equal(rig.read(ID_A, "b.txt"), "bb");
    assert.equal((await target.call({ op: "paste", root: ID_B, toDir: "" })).pasted, true, "the clip outlives a drag");
  });

  it("MW70/MW76 a used, revoked, expired or replayed token is refused and nothing moves", async () => {
    const used = await begin("x.txt");
    await drop(used.token, "copy");
    assert.deepEqual(await drop(used.token, "copy", ID_B, ""), { error: "NotFound", why: "drag-ended" }, "MW76 replay");
    const revoked = await begin("x.txt");
    await source.call({ op: "dragRevoke", token: revoked.token });
    assert.deepEqual(await drop(revoked.token), { error: "NotFound", why: "drag-ended" }, "MW74 cancel then drop");
    const old = await begin("x.txt");
    rig.mono += 30_001;
    assert.deepEqual(await drop(old.token), { error: "NotFound", why: "drag-ended" });
    assert.deepEqual(rig.names(ID_B), ["x.txt"]);
    assert.equal(rig.read(ID_A, "x.txt"), "hello");
  });

  it("MW74 a revoke after the drop changes nothing: the transfer ran once", async () => {
    const { token } = await begin("x.txt");
    assert.equal((await drop(token, "copy")).pasted, true);
    assert.deepEqual(await source.call({ op: "dragRevoke", token }), { ok: true });
    assert.deepEqual(rig.names(ID_B), ["x.txt"]);
  });

  it("MW70 a token dies with its source session and with its root", async () => {
    const first = await begin("x.txt");
    dead.add("1:1");
    source.sessions.sweep();
    assert.deepEqual(await drop(first.token), { error: "NotFound", why: "drag-ended" });
    openWindow();
    const second = await begin("x.txt");
    assert.deepEqual(await source.call({ op: "removeRoot", root: ID_A }), { ok: true });
    rig.roots.map.set(ID_A, rig.a);
    assert.deepEqual(await drop(second.token), { error: "NotFound", why: "drag-ended" });
    assert.equal(rig.read(ID_A, "x.txt"), "hello");
  });

  it("MW70 a drop that names no dragBegin is refused once the wait is over", async () => {
    assert.deepEqual(await drop(nonce()), { error: "NotFound", why: "drag-ended" });
  });

  it("MW70 a dragBegin that arrives after its drop is still the drag", async () => {
    const token = nonce();
    const dropped = drop(token, "copy");
    await begin("x.txt", ID_A, token);
    assert.equal((await dropped).pasted, true);
  });

  it("MW73 main refuses a drop onto the dragged folder's own descendant", async () => {
    const cut = await begin("dir");
    assert.ok((await drop(cut.token, "cut", ID_A, "dir/sub")).error);
    const copy = await begin("dir");
    assert.deepEqual(await drop(copy.token, "copy", ID_A, "dir/sub"), { error: "Unsupported" });
    assert.deepEqual(rig.names(ID_A, "dir"), ["sub"]);
    assert.deepEqual(rig.names(ID_A, "dir/sub"), ["b.txt"]);
  });

  it("MW73 a read-only target refuses; a read-only source copies but does not cut", async () => {
    rig.roots.edits.delete(ID_B);
    const into = await begin("x.txt");
    assert.ok((await drop(into.token, "copy")).error);
    rig.roots.edits.add(ID_B);
    rig.roots.edits.delete(ID_A);
    const cut = await begin("x.txt");
    assert.ok((await drop(cut.token, "cut")).error);
    const copy = await begin("x.txt");
    assert.equal((await drop(copy.token, "copy")).pasted, true);
    assert.equal(rig.read(ID_A, "x.txt"), "hello");
  });

  it("MW70 an entry replaced after its dragBegin is refused as a conflict", async () => {
    const { token } = await begin("x.txt");
    fs.rmSync(rig.at(ID_A, "x.txt"));
    rig.write(ID_A, "x.txt", "other");
    assert.deepEqual(await drop(token, "copy"), { error: "Conflict" });
    assert.deepEqual(rig.names(ID_B), []);
  });

  it("#233 a drop names the end it lost: the entry dragged, or the folder it was going to", async () => {
    const gone = await begin("x.txt");
    fs.rmSync(rig.at(ID_A, "x.txt"));
    assert.deepEqual(await drop(gone.token, "copy"), { error: "NotFound", why: "source-gone" });
    const within = await begin("dir/sub/b.txt");
    fs.rmSync(rig.at(ID_A, "dir/sub/b.txt"));
    assert.deepEqual(await drop(within.token, "cut", ID_A, ""), { error: "NotFound", why: "source-gone" });
    rig.write(ID_A, "y.txt", "why");
    const nowhere = await begin("y.txt");
    assert.deepEqual(await drop(nowhere.token, "copy", ID_B, "missing"), { error: "NotFound", why: "target-gone" });
    assert.deepEqual(rig.names(ID_B), []);
    assert.equal(rig.read(ID_A, "y.txt"), "why");
  });

  it("MW69 a bad nonce, a duplicate nonce and a bad mode are refused", async () => {
    assert.ok((await begin("x.txt", ID_A, "nope")).answer.error);
    const { token } = await begin("x.txt");
    assert.ok((await begin("x.txt", ID_A, token)).answer.error);
    assert.deepEqual(await drop(token, "move"), { error: "Unsupported" });
    assert.equal(rig.read(ID_A, "x.txt"), "hello");
  });
});
