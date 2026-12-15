// The sessions behind app://files/api/fs (ADR 0098): each belongs to the frame that opened it
// (LF4), a bounded number of files frames hold them (ruling 2026-12-13 disk file tabs), roots reach
// the page by label only (LF25), the picker is focus-bound and rate-capped across frames (LF11), a
// removed root stops answering everywhere (LF17), and every queue is capped (LF19, LF21).
// `windowFocus` answers from main's injected focus state without queueing (FP19).
const { describe, it, beforeEach } = require("node:test");
const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const { fakeRoots } = require("./fake-roots");

const modulePath = path.join(__dirname, "..", "native", "hostFsSessions.mjs");
const hubPath = path.join(__dirname, "..", "native", ".generated", "hostfs", "fs-watch.mjs");
const ID_A = "a".repeat(16);
const ID_B = "b".repeat(16);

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
    ({ createFsSessions } = await import(pathToFileURL(modulePath).href));
    ({ createWatchHub } = await import(pathToFileURL(hubPath).href));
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

  it("refuses a rename where edits are off, a delete with no Trash wired, and the Connector's own picker ops (LF34, LF56)", async () => {
    const id = sessions.hello("1:1");
    roots.edits.delete(ID_A);
    const rename = { op: "rename", root: ID_A, rel: "src", to: "src2", overwrite: false };
    assert.deepEqual(await sessions.call(id, "1:1", rename), { error: "ReadOnly" });
    roots.edits.add(ID_A);
    assert.deepEqual(await sessions.call(id, "1:1", { op: "delete", root: ID_A, rel: "src", recursive: true }), { error: "Io", why: "no-trash" });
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

  it("FP19 answers windowFocus from the injected dep, fails closed by default, never queues, and serves machine sessions", async () => {
    const id = sessions.hello("1:1");
    assert.deepEqual(await sessions.call(id, "1:1", { op: "windowFocus" }), { ok: true, focused: false, sinceFocusMs: null });
    await assert.rejects(sessions.call("f".repeat(32), "1:1", { op: "windowFocus" }), { status: 403 });
    await assert.rejects(sessions.call(id, "1:2", { op: "windowFocus" }), { status: 403 });

    const gate = deferred();
    let focusState = { focused: true, sinceFocusMs: 42 };
    let routed = 0;
    const machines = () => ({ scope: (m) => m === "m1", machineOf: () => null, open: () => {}, close: () => {}, route: async (session) => (session.scope ? (routed += 1, { error: "Unsupported" }) : null) });
    const custom = open({ ops: { stat: () => gate.promise }, windowFocus: () => focusState, machines });
    const localId = custom.hello("1:1");
    const machineId = custom.hello("1:2", "m1");
    const queued = Array.from({ length: 8 }, () => custom.call(localId, "1:1", { op: "stat", root: ID_A, rel: "" }));
    assert.deepEqual(await custom.call(localId, "1:1", { op: "windowFocus" }), { ok: true, focused: true, sinceFocusMs: 42 });
    focusState = { focused: false, sinceFocusMs: 120 };
    assert.deepEqual(await custom.call(machineId, "1:2", { op: "windowFocus" }), { ok: true, focused: false, sinceFocusMs: 120 });
    assert.equal(routed, 0);
    gate.resolve({ kind: "file", size: 1, mtimeMs: 0 });
    await Promise.all(queued);
  });

  it("pops main's menu for its own frame's session only, outside the queue, and answers the chosen id", async () => {
    const asked = [];
    const gate = deferred();
    const custom = open({ ops: { stat: () => gate.promise }, menu: async (fields) => { asked.push(fields); return { ok: true, chosen: "rename" }; } });
    const id = custom.hello("1:1");
    const fields = { items: [{ id: "rename", disabled: false }], held: null };
    await assert.rejects(custom.call(id, "1:2", { op: "menu", ...fields }), { status: 403 });
    const queued = Array.from({ length: 8 }, () => custom.call(id, "1:1", { op: "stat", root: ID_A, rel: "" }));
    assert.deepEqual(await custom.call(id, "1:1", { op: "menu", ...fields }), { ok: true, chosen: "rename" });
    assert.deepEqual(asked, [fields]);
    assert.deepEqual(await sessions.call(sessions.hello("1:3"), "1:3", { op: "menu", ...fields }), { error: "Unsupported" });
    gate.resolve({ kind: "file", size: 1, mtimeMs: 0 });
    await Promise.all(queued);
  });

  describe("saving a file (ADR 0099)", () => {
    const crypto = require("node:crypto");
    const sha = (text) => crypto.createHash("sha256").update(text).digest("hex");
    const file = () => path.join(dir, "src", "a.md");
    const save = (text, extra = {}) => ({
      op: "write", root: ID_A, rel: "src/a.md", data: Buffer.from(text).toString("base64"), offset: 0, total: Buffer.byteLength(text),
      expect: sha("# hello"), create: false, overwrite: true, ...extra,
    });

    it("answers ReadOnly in a folder made read-only, and changes nothing (LF34, MW35)", async () => {
      const id = sessions.hello("1:1");
      roots.edits.delete(ID_A);
      assert.deepEqual(await sessions.call(id, "1:1", save("# mine")), { error: "ReadOnly" });
      assert.equal(fs.readFileSync(file(), "utf8"), "# hello");
    });

    it("saves over the file it loaded, and answers Conflict once the disk has moved on (LF15)", async () => {
      const id = sessions.hello("1:1");
      roots.edits.add(ID_A);
      assert.deepEqual(await sessions.call(id, "1:1", save("# mine")), { ok: true, saved: 6 });
      assert.equal(fs.readFileSync(file(), "utf8"), "# mine");
      assert.deepEqual(await sessions.call(id, "1:1", save("# again")), { error: "Conflict" });
      assert.equal(fs.readFileSync(file(), "utf8"), "# mine");
    });

    it("refuses a save that does not say what it expects on disk (LF35)", async () => {
      const id = sessions.hello("1:1");
      roots.edits.add(ID_A);
      assert.deepEqual(await sessions.call(id, "1:1", save("# mine", { expect: "any" })), { error: "Unsupported" });
      assert.deepEqual(await sessions.call(id, "1:1", save("# mine", { create: true })), { error: "Unsupported" });
      assert.equal(fs.readFileSync(file(), "utf8"), "# hello");
    });

    it("creates a file that is not there, and never over one that is (LF35)", async () => {
      const id = sessions.hello("1:1");
      roots.edits.add(ID_A);
      const fresh = { expect: null, create: true, overwrite: false };
      assert.deepEqual(await sessions.call(id, "1:1", save("new", { rel: "src/b.omd", ...fresh })), { ok: true, saved: 3 });
      assert.equal(fs.readFileSync(path.join(dir, "src", "b.omd"), "utf8"), "new");
      assert.deepEqual(await sessions.call(id, "1:1", save("clobber", { ...fresh })), { error: "AlreadyExists" });
      assert.equal(fs.readFileSync(file(), "utf8"), "# hello");
    });

    it("answers ReadOnly when edits are turned off between a save's first chunk and its last (LF34)", async () => {
      const id = sessions.hello("1:1");
      roots.edits.add(ID_A);
      const text = "# two chunks";
      const first = save(text, { data: Buffer.from("# two").toString("base64") });
      assert.deepEqual(await sessions.call(id, "1:1", first), { ok: true, received: 5 });
      roots.edits.delete(ID_A);
      const last = save(text, { data: Buffer.from(" chunks").toString("base64"), offset: 5 });
      assert.deepEqual(await sessions.call(id, "1:1", last), { error: "ReadOnly" });
      assert.equal(fs.readFileSync(file(), "utf8"), "# hello");
    });

    it("lets one of two saves of the same file win and tells the other Conflict (LF36)", async () => {
      const tree = sessions.hello("1:1");
      const pane = sessions.hello("1:2");
      roots.edits.add(ID_A);
      const texts = ["# tree", "# pane"];
      const answers = await Promise.all([sessions.call(tree, "1:1", save(texts[0])), sessions.call(pane, "1:2", save(texts[1]))]);
      const winner = answers.findIndex((answer) => answer.ok === true);
      assert.deepEqual(answers.toSorted((a, b) => Number(Boolean(b.ok)) - Number(Boolean(a.ok))), [{ ok: true, saved: 6 }, { error: "Conflict" }]);
      assert.equal(fs.readFileSync(file(), "utf8"), texts[winner]);
    });

    it("never writes under .git, by name or through a link (LF12, LF37)", async () => {
      const id = sessions.hello("1:1");
      roots.edits.add(ID_A);
      fs.mkdirSync(path.join(dir, ".git"));
      fs.writeFileSync(path.join(dir, ".git", "config"), "# hello");
      fs.symlinkSync(path.join(dir, ".git", "config"), path.join(dir, "x"));
      for (const rel of [".git/config", "x", ".GIT/config"]) {
        assert.deepEqual(await sessions.call(id, "1:1", save("[hooks]", { rel })), { error: "PermissionDenied" }, rel);
      }
      assert.equal(fs.readFileSync(path.join(dir, ".git", "config"), "utf8"), "# hello");
    });

    it("asks in main's box before a file tools run, once per session, and Cancel saves nothing (LF37)", async () => {
      const asked = [];
      let answer = false;
      sessions = open({ confirmSensitive: async (what) => { asked.push(what); return answer; } });
      roots.edits.add(ID_A);
      fs.writeFileSync(path.join(dir, ".envrc"), "# hello");
      const id = sessions.hello("1:1");
      const envrc = (text, expect) => save(text, { rel: ".envrc", expect: sha(expect) });
      assert.deepEqual(await sessions.call(id, "1:1", envrc("export A=1", "# hello")), { error: "PermissionDenied" });
      assert.equal(fs.readFileSync(path.join(dir, ".envrc"), "utf8"), "# hello");
      answer = true;
      assert.deepEqual(await sessions.call(id, "1:1", envrc("export A=1", "# hello")), { ok: true, saved: 10 });
      assert.deepEqual(await sessions.call(id, "1:1", envrc("export A=2", "export A=1")), { ok: true, saved: 10 });
      assert.deepEqual(asked, [{ label: "~/aa", name: ".envrc" }, { label: "~/aa", name: ".envrc" }]);
      const other = sessions.hello("1:2");
      focused = false;
      assert.deepEqual(await sessions.call(other, "1:2", envrc("export A=3", "export A=2")), { error: "Interrupted" });
    });

    it("turns a read-only folder's edits on only by the owner's yes in main's box (LF32, MW39)", async () => {
      const asked = [];
      let answer = false;
      sessions = open({ confirmEdits: async (what) => { asked.push(what); return answer; } });
      roots.edits.delete(ID_A);
      const id = sessions.hello("1:1");
      assert.deepEqual(await sessions.call(id, "1:1", { op: "allowEdits", root: ID_B }), { error: "PermissionDenied" });
      assert.deepEqual(await sessions.call(id, "1:1", { op: "allowEdits", root: ID_A }), { ok: true, allowEdits: false });
      assert.equal(roots.edits.has(ID_A), false);
      answer = true;
      assert.deepEqual(await sessions.call(id, "1:1", { op: "allowEdits", root: ID_A }), { ok: true, allowEdits: true });
      assert.deepEqual(asked, [{ label: "~/aa", path: dir }, { label: "~/aa", path: dir }]);
      assert.ok(sessions.events(id, "1:1", 0).events.some((event) => event.op === "roots"));
      assert.deepEqual(await sessions.call(id, "1:1", { op: "allowEdits", root: ID_A }), { ok: true, allowEdits: true });
      assert.equal(asked.length, 2, "an allowed folder is not asked about again");
    });

    it("counts the edits box in the same 3 per 10 s as the folder picker, and needs focus (LF29)", async () => {
      sessions = open({ confirmEdits: async () => false });
      roots.edits.delete(ID_A);
      const id = sessions.hello("1:1");
      focused = false;
      assert.deepEqual(await sessions.call(id, "1:1", { op: "allowEdits", root: ID_A }), { error: "Interrupted" });
      focused = true;
      await sessions.call(id, "1:1", { op: "chooseRoot" });
      await sessions.call(id, "1:1", { op: "allowEdits", root: ID_A });
      await sessions.call(id, "1:1", { op: "chooseRoot" });
      assert.deepEqual(await sessions.call(id, "1:1", { op: "allowEdits", root: ID_A }), { error: "Interrupted" });
    });

    it("drops a half-sent save when its session ends", async () => {
      const id = sessions.hello("1:1");
      roots.edits.add(ID_A);
      await sessions.call(id, "1:1", save("# two chunks", { data: Buffer.from("# two").toString("base64") }));
      sessions.closeAll();
      assert.equal(sessions.size(), 0);
      assert.equal(fs.readFileSync(file(), "utf8"), "# hello");
    });
  });
});
