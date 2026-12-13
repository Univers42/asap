// The sessions behind app://files/api/fs (ADR 0098): each belongs to the frame that opened it
// (LF4), a bounded number of files frames hold them (ruling 2026-12-13 disk file tabs), roots reach
// the page by label only (LF25), the picker is focus-bound and rate-capped across frames (LF11), a
// removed root stops answering everywhere (LF17), and every queue is capped (LF19, LF21).
const { describe, it, beforeEach } = require("node:test");
const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const modulePath = path.join(__dirname, "..", "native", "hostFsSessions.mjs");
const hubPath = path.join(__dirname, "..", "native", ".generated", "hostfs", "fs-watch.mjs");
const ID_A = "a".repeat(16);
const ID_B = "b".repeat(16);

function fakeRoots(dirs) {
  const map = new Map(Object.entries(dirs));
  return {
    map,
    list: async () => [...map.keys()].map((id) => ({ id, label: `~/${id.slice(0, 2)}`, missing: false, allowEdits: false })),
    resolve: async (id) => map.get(id) ?? null,
    add: async (abs) => { map.set(ID_B, abs); return { id: ID_B, label: "~/picked" }; },
    remove: async (id) => map.delete(id),
  };
}

function deferred() {
  let resolve;
  const promise = new Promise((done) => { resolve = done; });
  return { promise, resolve };
}

describe("hostFsSessions (ADR 0098)", { skip: process.platform === "win32" && "Windows is off this round (LF23)" }, () => {
  let createFsSessions, createWatchHub, dir, roots, watchers, live, focused, sessions;
  const open = (extra = {}) => createFsSessions({
    roots, chooseFolder: async () => null, isFocused: () => focused, isLive: (key) => live.has(key),
    hub: createWatchHub({ watchDir: (target, _options, listener) => { const w = new EventEmitter(); w.target = target; w.fire = listener; w.close = () => { w.closed = true; }; watchers.push(w); return w; }, schedule: (fn) => setImmediate(fn), cancel: clearImmediate }),
    ...extra,
  });

  beforeEach(async () => {
    ({ createFsSessions } = await import(modulePath));
    ({ createWatchHub } = await import(hubPath));
    dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "host-fs-sessions-")));
    fs.mkdirSync(path.join(dir, "src"));
    fs.writeFileSync(path.join(dir, "src", "a.md"), "# hello");
    roots = fakeRoots({ [ID_A]: dir });
    watchers = [];
    live = new Set(["1:1", "1:2"]);
    focused = true;
    sessions = open();
  });

  it("mints a 32-hex session per hello, for the tree's frame and for a file pane's frame alike", async () => {
    const tree = sessions.hello("1:1");
    assert.match(tree, /^[a-f0-9]{32}$/);
    assert.notEqual(sessions.hello("1:1"), tree);
    const pane = sessions.hello("1:2");
    assert.equal((await sessions.call(tree, "1:1", { op: "roots" })).ok, true);
    assert.equal((await sessions.call(pane, "1:2", { op: "roots" })).ok, true);
  });

  it("closes a gone frame's sessions at the next hello and keeps the live frame's", async () => {
    const old = sessions.hello("1:1");
    const kept = sessions.hello("1:2");
    live.delete("1:1");
    sessions.hello("1:2");
    await assert.rejects(sessions.call(old, "1:1", { op: "roots" }), { status: 403 });
    assert.equal((await sessions.call(kept, "1:2", { op: "roots" })).ok, true);
  });

  it("serves at most 16 frames at once, and a closed pane frees its place (LF28)", () => {
    for (let frame = 1; frame <= 16; frame += 1) { live.add(`2:${frame}`); sessions.hello(`2:${frame}`); }
    live.add("2:17");
    assert.throws(() => sessions.hello("2:17"), { status: 429 });
    assert.match(sessions.hello("2:16"), /^[a-f0-9]{32}$/);
    live.delete("2:1");
    assert.match(sessions.hello("2:17"), /^[a-f0-9]{32}$/);
  });

  it("gives one frame at most 4 sessions (LF28)", () => {
    for (let count = 0; count < 4; count += 1) sessions.hello("1:1");
    assert.throws(() => sessions.hello("1:1"), { status: 429 });
    assert.match(sessions.hello("1:2"), /^[a-f0-9]{32}$/);
  });

  it("refuses a session used from another frame, and an unknown session (LF4)", async () => {
    const id = sessions.hello("1:1");
    await assert.rejects(sessions.call(id, "1:2", { op: "roots" }), { status: 403 });
    await assert.rejects(sessions.call("f".repeat(32), "1:1", { op: "roots" }), { status: 403 });
  });

  it("lists roots by id and label, never by path (LF25)", async () => {
    const id = sessions.hello("1:1");
    const answer = await sessions.call(id, "1:1", { op: "roots" });
    assert.deepEqual(answer.roots.map((root) => Object.keys(root).sort()), [["allowEdits", "id", "label", "missing"]]);
    assert.ok(!JSON.stringify(answer).includes(dir));
  });

  it("lists and reads inside a root, and answers a root it cannot resolve with PermissionDenied", async () => {
    const id = sessions.hello("1:1");
    const listed = await sessions.call(id, "1:1", { op: "list", root: ID_A, rel: "src" });
    assert.deepEqual(listed.entries, [{ name: "a.md", kind: "file" }]);
    const read = await sessions.call(id, "1:1", { op: "read", root: ID_A, rel: "src/a.md", offset: 0, length: 100 });
    assert.equal(Buffer.from(read.data, "base64").toString(), "# hello");
    assert.ok(!JSON.stringify(read).includes(dir));
    assert.deepEqual(await sessions.call(id, "1:1", { op: "stat", root: ID_B, rel: "" }), { error: "PermissionDenied" });
    assert.deepEqual(await sessions.call(id, "1:1", { op: "read", root: ID_A, rel: "..", offset: 0, length: 1 }), { error: "PermissionDenied" });
  });

  it("refuses every write this round, and the Connector's own picker ops", async () => {
    const id = sessions.hello("1:1");
    for (const op of ["write", "mkdir", "rename", "delete"]) {
      assert.deepEqual(await sessions.call(id, "1:1", { op, root: ID_A, rel: "src" }), { error: "ReadOnly" });
    }
    for (const op of ["pick", "addRoot"]) assert.deepEqual(await sessions.call(id, "1:1", { op }), { error: "Unsupported" });
    assert.ok(fs.existsSync(path.join(dir, "src", "a.md")));
  });

  it("delivers watch changes as events after a cursor, and ends the watch on unwatch", async () => {
    const id = sessions.hello("1:1");
    const { watch } = await sessions.call(id, "1:1", { op: "watch", root: ID_A, rel: "src" });
    assert.equal(watchers[0].target, path.join(dir, "src"));
    const waiting = new Promise((resolve) => sessions.wait(id, "1:1", resolve));
    watchers[0].fire("rename", "b.md");
    await waiting;
    const first = sessions.events(id, "1:1", 0);
    assert.deepEqual(first.events.map((event) => event.op), ["changed"]);
    assert.deepEqual(first.events[0].names, ["b.md"]);
    assert.deepEqual(sessions.events(id, "1:1", first.next).events, []);
    assert.equal((await sessions.call(id, "1:1", { op: "unwatch", watch })).ok, true);
    assert.equal(watchers[0].closed, true);
  });

  it("closes a removed root's watches in every session and answers later ops PermissionDenied (LF17)", async () => {
    const one = sessions.hello("1:1");
    const two = sessions.hello("1:1");
    await sessions.call(one, "1:1", { op: "watch", root: ID_A, rel: "" });
    await sessions.call(two, "1:1", { op: "watch", root: ID_A, rel: "src" });
    assert.equal((await sessions.call(one, "1:1", { op: "removeRoot", root: ID_A })).ok, true);
    assert.ok(watchers.every((w) => w.closed));
    assert.deepEqual(await sessions.call(two, "1:1", { op: "list", root: ID_A, rel: "" }), { error: "PermissionDenied" });
    assert.ok(sessions.events(two, "1:1", 0).events.some((event) => event.op === "roots"));
  });

  it("opens the picker only with focus, one at a time, at most 3 per 10 s across every frame (LF11)", async () => {
    let clock = 0;
    const gate = deferred();
    let opened = 0;
    sessions = open({ now: () => clock, chooseFolder: async () => { opened += 1; await gate.promise; return null; } });
    const id = sessions.hello("1:1");
    focused = false;
    assert.deepEqual(await sessions.call(id, "1:1", { op: "chooseRoot" }), { error: "Interrupted" });
    focused = true;
    const first = sessions.call(id, "1:1", { op: "chooseRoot" });
    assert.deepEqual(await sessions.call(id, "1:1", { op: "chooseRoot" }), { error: "Interrupted" });
    gate.resolve();
    assert.deepEqual(await first, { ok: true, root: null });
    assert.deepEqual(await sessions.call(id, "1:1", { op: "chooseRoot" }), { ok: true, root: null });
    assert.deepEqual(await sessions.call(id, "1:1", { op: "chooseRoot" }), { ok: true, root: null });
    assert.deepEqual(await sessions.call(id, "1:1", { op: "chooseRoot" }), { error: "Interrupted" });
    assert.equal(opened, 3);
    const pane = sessions.hello("1:2");
    assert.deepEqual(await sessions.call(pane, "1:2", { op: "chooseRoot" }), { error: "Interrupted" });
    assert.equal(opened, 3);
    clock = 10_001;
    assert.deepEqual(await sessions.call(pane, "1:2", { op: "chooseRoot" }), { ok: true, root: null });
  });

  it("adds the chosen folder and tells every session the roots changed", async () => {
    sessions = open({ chooseFolder: async () => dir });
    const id = sessions.hello("1:1");
    const other = sessions.hello("1:1");
    assert.deepEqual(await sessions.call(id, "1:1", { op: "chooseRoot" }), { ok: true, root: { id: ID_B, label: "~/picked" } });
    assert.ok(sessions.events(other, "1:1", 0).events.some((event) => event.op === "roots"));
  });

  it("runs 8 ops at once and queues the rest: 12 tabs all answer (LF21)", async () => {
    const gate = deferred();
    let running = 0, peak = 0;
    const ops = { stat: async () => { running += 1; peak = Math.max(peak, running); await gate.promise; running -= 1; return { kind: "file", size: 1, mtimeMs: 0 }; } };
    sessions = open({ ops, nodeWide: 16 });
    const id = sessions.hello("1:1");
    const calls = Array.from({ length: 12 }, () => sessions.call(id, "1:1", { op: "stat", root: ID_A, rel: "" }));
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(peak, 8);
    gate.resolve();
    const answers = await Promise.all(calls);
    assert.ok(answers.every((answer) => answer.ok === true));
  });

  it("refuses with 429 past 64 queued, and runs at most 2 ops across the app (LF19)", async () => {
    const gate = deferred();
    let running = 0, peak = 0;
    const ops = { stat: async () => { running += 1; peak = Math.max(peak, running); await gate.promise; running -= 1; return { kind: "file", size: 1, mtimeMs: 0 }; } };
    sessions = open({ ops });
    const id = sessions.hello("1:1");
    const calls = Array.from({ length: 72 }, () => sessions.call(id, "1:1", { op: "stat", root: ID_A, rel: "" }));
    await assert.rejects(sessions.call(id, "1:1", { op: "stat", root: ID_A, rel: "" }), { status: 429 });
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(peak, 2);
    gate.resolve();
    assert.equal((await Promise.all(calls)).length, 72);
  });

  it("answers an op that overruns its deadline with Interrupted", async () => {
    sessions = open({ ops: { stat: () => new Promise(() => {}) }, opTimeoutMs: 20 });
    const id = sessions.hello("1:1");
    assert.deepEqual(await sessions.call(id, "1:1", { op: "stat", root: ID_A, rel: "" }), { error: "Interrupted" });
  });

  it("holds at most 64 sessions and reaps the idle ones and those of a gone frame (LF19)", async () => {
    let clock = 0;
    sessions = open({ now: () => clock });
    const first = sessions.hello("1:1");
    await sessions.call(first, "1:1", { op: "watch", root: ID_A, rel: "" });
    for (let frame = 1; frame <= 16; frame += 1) {
      live.add(`3:${frame}`);
      for (let count = frame === 1 ? 1 : 0; count < 4; count += 1) sessions.hello(frame === 1 ? "1:1" : `3:${frame}`);
    }
    assert.equal(sessions.size(), 64);
    assert.throws(() => sessions.hello("3:2"), { status: 429 });
    clock = 60_001;
    sessions.sweep();
    assert.equal(sessions.size(), 0);
    assert.ok(watchers.every((w) => w.closed));
    sessions.hello("1:1");
    live.delete("1:1");
    sessions.sweep();
    assert.equal(sessions.size(), 0);
  });
});
