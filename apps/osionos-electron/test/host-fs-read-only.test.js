// Make read-only on this computer's folders (groot ruling machines-writes MW38): it only turns safety
// on, so main shows no box; it tells every session the roots changed, and a save staged before it is
// refused at its next chunk (LF34).
const { describe, it, beforeEach } = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const { EventEmitter } = require("node:events");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const { fakeRoots } = require("./fake-roots");
const { defer } = require("./support/defer.js");

const modulePath = path.join(__dirname, "..", "native", "hostFsSessions.mjs");
const hubPath = path.join(__dirname, "..", "native", ".generated", "hostfs", "fs-watch.mjs");
const ID_A = "a".repeat(16);
const ID_B = "b".repeat(16);
const sha = (text) => crypto.createHash("sha256").update(text).digest("hex");

describe("Make read-only on this computer (MW38)", { skip: process.platform === "win32" && "Windows is off this round (LF23)" }, () => {
  let dir, roots, sessions, boxes, open;

  beforeEach(async (t) => {
    const { createFsSessions } = await import(pathToFileURL(modulePath).href);
    const { createWatchHub } = await import(pathToFileURL(hubPath).href);
    dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "host-fs-read-only-")));
    defer(t, () => fs.rmSync(dir, { recursive: true, force: true }));
    fs.writeFileSync(path.join(dir, "a.md"), "# hello");
    roots = fakeRoots({ [ID_A]: dir });
    boxes = 0;
    const box = async () => { boxes += 1; return true; };
    open = (extra = {}) => createFsSessions({
      roots, chooseFolder: async () => null, isFocused: () => true, isLive: () => true,
      confirmEdits: box, confirmSensitive: box, confirmWorkspace: box,
      hub: createWatchHub({ watchDir: () => Object.assign(new EventEmitter(), { close() {} }), schedule: (fn) => setImmediate(fn), cancel: clearImmediate }),
      ...extra,
    });
    sessions = open();
  });

  it("holds a folder's edits with no box, and tells every session the roots changed", async () => {
    const id = sessions.hello("1:1");
    const other = sessions.hello("1:2");
    assert.deepEqual(await sessions.call(id, "1:1", { op: "makeReadOnly", root: ID_A }), { ok: true, allowEdits: false });
    assert.equal(boxes, 0);
    assert.equal(roots.held.has(ID_A), true);
    assert.equal((await sessions.call(id, "1:1", { op: "roots" })).roots[0].allowEdits, false);
    assert.ok(sessions.events(other, "1:2", 0).events.some((event) => event.op === "roots"));
    assert.deepEqual(await sessions.call(id, "1:1", { op: "makeReadOnly", root: ID_B }), { error: "PermissionDenied" });
  });

  it("refuses a save staged before it at the save's next chunk, and leaves the file as it was (LF34)", async () => {
    const id = sessions.hello("1:1");
    const chunk = (text, offset) => ({
      op: "write", root: ID_A, rel: "a.md", data: Buffer.from(text).toString("base64"), offset, total: 12,
      expect: sha("# hello"), create: false, overwrite: true,
    });
    assert.deepEqual(await sessions.call(id, "1:1", chunk("# two", 0)), { ok: true, received: 5 });
    await sessions.call(id, "1:1", { op: "makeReadOnly", root: ID_A });
    assert.deepEqual(await sessions.call(id, "1:1", chunk(" chunks", 5)), { error: "ReadOnly" });
    assert.equal(fs.readFileSync(path.join(dir, "a.md"), "utf8"), "# hello");
  });

  it("is queued like every other op, so a session past its queue is refused 429 and nothing changes", async () => {
    let release;
    const gate = new Promise((done) => { release = done; });
    sessions = open({ ops: { stat: async () => { await gate; return { kind: "file", size: 1, mtimeMs: 0 }; } } });
    const id = sessions.hello("1:1");
    const calls = Array.from({ length: 72 }, () => sessions.call(id, "1:1", { op: "stat", root: ID_A, rel: "" }));
    await assert.rejects(sessions.call(id, "1:1", { op: "makeReadOnly", root: ID_A }), { status: 429 });
    assert.equal(roots.held.has(ID_A), false);
    release();
    await Promise.all(calls);
  });
});
