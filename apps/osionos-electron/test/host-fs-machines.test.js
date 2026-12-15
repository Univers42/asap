// The machines' dispatcher behind app://files/api/fs (ruling machines-ssh MS18-MS24, MS26), driven
// through createFsApi().handle over an in-memory SFTP client and a fake link: a machine session's
// whole Explorer flow, the kind split (MS19), the refused link states (MS20), a replaced root
// (MS21), the add box (MS22), no remote path in any answer or event (MS23) and the polled watch
// (MS24). The real server is remote-fs-parity-sshd.test.js.
const { describe, it, beforeEach } = require("node:test");
const assert = require("node:assert/strict");
const { flush } = require("./support/fake-clock.js");
const { ROOT, file, fakeClient } = require("./support/fake-remote-client.js");
const { MACHINE, LOCAL_ID, setup, addNotes } = require("./support/machine-fs-world.js");

const ADDRESS = "1b6c2f1e-4a7d-4c3b-9f21-6d8e5a4b3c2d";
// An event without the session sequence number every push carries.
const unsequenced = (events) => events.map(({ seq: _seq, ...event }) => event);
const LEAK = /zz-probe-user|\/home\/|\/etc|\/srv|\/var|build-host|10\.0\.0\.7/;

describe("a machine session's Explorer (MS18, MS22, MS26)", { skip: process.platform === "win32" && "Windows is off this round (LF23)" }, () => {
  it("walks hello → roots → pick → addRoot → roots → list → read", async (t) => {
    const world = await setup(t);
    const session = await world.hello(MACHINE);
    assert.deepEqual((await world.answer({ op: "roots", session })).body, { ok: true, roots: [] });
    assert.deepEqual((await world.answer({ op: "pick", session, rel: "", hidden: false })).body, { ok: true, dirs: ["docs", "notes"], truncated: false });
    const added = await world.answer({ op: "addRoot", session, rel: "notes" });
    assert.equal(added.status, 200);
    assert.match(added.body.root.id, /^[a-f0-9]{16}$/);
    assert.notEqual(added.body.root.id, LOCAL_ID);
    assert.deepEqual(added.body, { ok: true, root: { id: added.body.root.id, label: "~/notes" } });
    // MW37: the fake client cannot make the uid's temp, so the folder is shown read-only with that why.
    assert.deepEqual(world.asked, [{ label: "~/notes", machine: "build box", readOnly: true }]);
    const root = added.body.root.id;
    assert.deepEqual((await world.answer({ op: "roots", session })).body, { ok: true, roots: [{ id: root, label: "~/notes", missing: false, allowEdits: false, why: "server-read-only" }] });
    const listed = await world.answer({ op: "list", session, root, rel: "" });
    assert.deepEqual(listed.body.entries.map((entry) => entry.name), ["a.md", "dangling", "in-dir", "in-file", "out", "sub"]);
    assert.deepEqual((await world.answer({ op: "read", session, root, rel: "a.md", offset: 0, length: 5 })).body, { ok: true, data: Buffer.from("hello").toString("base64"), size: 11, mtimeMs: 1700000000000 });
    assert.deepEqual(world.events(session).map((event) => event.op), ["roots"]);
    assert.deepEqual(world.registry.dialled, [MACHINE]);
  });

  it("refuses an unknown machine and an address system at hello, and leaves the unscoped hello alone", async (t) => {
    const world = await setup(t);
    for (const machine of [ADDRESS, "2b6c2f1e-4a7d-4c3b-9f21-6d8e5a4b3c2d"]) {
      assert.deepEqual(await world.answer({ op: "hello", machine }), { status: 400, body: { error: "shape" } });
    }
    const session = await world.hello();
    assert.deepEqual((await world.answer({ op: "roots", session })).body, { ok: true, roots: [{ id: LOCAL_ID, label: "local", missing: false, allowEdits: false }] });
    assert.deepEqual((await world.answer({ op: "pick", session, rel: "", hidden: false })).body, { error: "Unsupported" });
    assert.deepEqual((await world.answer({ op: "addRoot", session, rel: "notes" })).body, { error: "Unsupported" });
    assert.equal(world.link.runs, 0);
  });

  it("stores nothing when the owner declines the box, and never asks for a refused folder (MS22)", async (t) => {
    const world = await setup(t, { confirm: false });
    const session = await world.hello(MACHINE);
    assert.deepEqual((await world.answer({ op: "addRoot", session, rel: "notes" })).body, { ok: true, root: null });
    for (const rel of [".ssh", ".ssh/keys"]) {
      assert.deepEqual((await world.answer({ op: "addRoot", session, rel })).body, { error: "PermissionDenied" }, rel);
    }
    assert.deepEqual((await world.answer({ op: "pick", session, rel: "", hidden: true })).body, { error: "Unsupported" });
    assert.equal(world.asked.length, 1);
    assert.deepEqual(world.store.list(MACHINE), []);
    assert.deepEqual(world.events(session), []);
    assert.deepEqual((await world.answer({ op: "chooseRoot", session })).body, { error: "Unsupported" });
  });

  it("never asks for nor stores a folder whose REALPATH name carries a control or format character (MS48)", async (t) => {
    const world = await setup(t);
    const session = await world.hello(MACHINE);
    const names = { rlo: "/srv/txt.\u202Egpj", newline: `/home/zz-probe-user/two\nlines` };
    for (const [rel, target] of Object.entries(names)) {
      Object.assign(world.tree, { [`/home/zz-probe-user/${rel}`]: { to: target }, [target]: { kind: "dir" } });
      assert.deepEqual((await world.answer({ op: "addRoot", session, rel })).body, { error: "PermissionDenied" }, rel);
    }
    assert.deepEqual(world.asked, []);
    assert.deepEqual(world.store.list(MACHINE), []);
  });

  it("never asks for nor stores a folder whose REALPATH answers a 4 KiB name (MS57)", async (t) => {
    const world = await setup(t);
    const session = await world.hello(MACHINE);
    const target = `/srv/${"n".repeat(4096)}`;
    Object.assign(world.tree, { "/home/zz-probe-user/long": { to: target }, [target]: { kind: "dir" } });
    assert.deepEqual((await world.answer({ op: "addRoot", session, rel: "long" })).body, { error: "PermissionDenied" });
    assert.deepEqual(world.asked, []);
    assert.deepEqual(world.store.list(MACHINE), []);
  });
});

describe("one kind per root (MS19)", { skip: process.platform === "win32" && "Windows is off this round (LF23)" }, () => {
  let world, session, plain, root;
  beforeEach(async (t) => {
    world = await setup(t);
    session = await world.hello(MACHINE);
    plain = await world.hello();
    root = await addNotes(world, session);
    world.link.runs = 0;
  });

  it("serves a machine root from its own session without asking the local roots", async () => {
    assert.deepEqual((await world.answer({ op: "stat", session, root, rel: "a.md" })).body, { ok: true, kind: "file", size: 11, mtimeMs: 1700000000000, readOnly: true });
    assert.equal(world.link.runs, 1);
    assert.deepEqual(world.resolved, []);
  });

  it("stat learns the uid only with a grant, fails closed and reuses the prepared link", async () => {
    const client = world.link.client;
    const original = client.stat.bind(client);
    client.stat = async (p) => ({ ...await original(p), uid: 42, mode: 0o644 });
    const readOnly = async () => (await world.answer({ op: "stat", session, root, rel: "a.md" })).body.readOnly;
    let probes = 0;
    client.createExclusive = async () => { probes++; throw new Error("denied"); };
    assert.equal(await readOnly(), true);
    assert.equal(probes, 0);
    await world.store.setAllowEdits(root, true);
    assert.equal(await readOnly(), true);
    assert.equal(probes, 1);
    Object.assign(client, {
      createExclusive: async (at) => { probes++; return at; },
      inspectHandle: async () => ({ uid: 42 }),
      closeHandle: async () => {},
      remove: async () => {},
      inspect: async () => ({ uid: 42, mode: 0o755, kind: "dir" }),
      rename: async () => { throw new Error("taken"); },
    });
    assert.equal(await readOnly(), false);
    const learned = probes;
    assert.equal(await readOnly(), false);
    assert.equal(probes, learned);
  });

  it("serves a local root from an unscoped session without the link", async () => {
    const listed = await world.answer({ op: "list", session: plain, root: LOCAL_ID, rel: "" });
    assert.deepEqual(listed.body.entries.map((entry) => entry.name), ["here.md"]);
    assert.equal(world.link.runs, 0);
    assert.deepEqual(world.resolved, [LOCAL_ID]);
  });

  it("answers ReadOnly to every change on a machine root not allowed edits, without dialling, and NotFound to pageOf", async () => {
    const changes = [
      { op: "write", rel: "a.md", data: "aGk=", offset: 0, total: 2, expect: "any", create: false, overwrite: false },
      { op: "mkdir", rel: "x" }, { op: "rename", rel: "a.md", to: "b.md", overwrite: false }, { op: "delete", rel: "a.md", recursive: false },
      { op: "move", rel: "a.md", toDir: "sub" }, { op: "asWorkspace" },
    ];
    for (const change of changes) {
      assert.deepEqual((await world.answer({ session, root, ...change })).body, { error: "ReadOnly" }, change.op);
    }
    assert.deepEqual((await world.answer({ op: "pageOf", session, root, rel: "a.md" })).body, { error: "NotFound" });
    assert.equal(world.link.runs, 0);
    assert.deepEqual(world.resolved, []);
  });

  it("removes a machine root from its own session, tells every session, and a watcher gets its last rescan (F12)", async () => {
    const { watch } = (await world.answer({ op: "watch", session, root, rel: "" })).body;
    world.events(plain);
    world.events(session);
    assert.deepEqual((await world.answer({ op: "removeRoot", session, root })).body, { ok: true });
    assert.deepEqual((await world.answer({ op: "roots", session })).body, { ok: true, roots: [] });
    assert.deepEqual(world.events(plain).map((event) => event.op), ["roots"]);
    assert.deepEqual(unsequenced(world.events(session)), [{ op: "rescan", watch }, { op: "roots" }]);
    assert.deepEqual((await world.answer({ op: "list", session: plain, root, rel: "" })).body, { error: "NotFound" });
    assert.deepEqual(world.resolved, []);
  });
});

describe("a link that is not up refuses without a run (MS20)", { skip: process.platform === "win32" && "Windows is off this round (LF23)" }, () => {
  for (const state of ["key-changed", "offline", "needs-key", "no-sftp", "unsupported"]) {
    it(`refuses every op while ${state}`, async (t) => {
      const world = await setup(t);
      const session = await world.hello(MACHINE);
      const root = await addNotes(world, session);
      world.link.status = state;
      world.link.runs = 0;
      for (const body of [{ op: "list", rel: "" }, { op: "stat", rel: "a.md" }, { op: "read", rel: "a.md", offset: 0, length: 1 }, { op: "watch", rel: "" }]) {
        assert.deepEqual((await world.answer({ session, root, ...body })).body, { error: "Interrupted" }, body.op);
      }
      assert.deepEqual((await world.answer({ op: "pick", session, rel: "", hidden: false })).body, { error: "Interrupted" });
      assert.deepEqual((await world.answer({ op: "addRoot", session, rel: "docs" })).body, { error: "Interrupted" });
      assert.deepEqual((await world.answer({ op: "roots", session })).body.roots[0].missing, true);
      assert.equal(world.link.runs, 0);
    });
  }

  it("drops a forgotten machine's folders and watches, tells every session, and answers NotFound without this computer's folders (F12)", async (t) => {
    const world = await setup(t);
    const session = await world.hello(MACHINE);
    const plain = await world.hello();
    const root = await addNotes(world, session);
    const { watch } = (await world.answer({ op: "watch", session, root, rel: "" })).body;
    assert.ok(watch);
    world.events(session);
    await world.registry.forget(MACHINE);
    world.link.runs = 0;
    assert.equal(world.clock.pending(), 0);
    assert.deepEqual(world.store.list(MACHINE), []);
    assert.deepEqual((await world.answer({ op: "roots", session })).body, { ok: true, roots: [] });
    for (const who of [session, plain]) {
      for (const body of [{ op: "list", rel: "" }, { op: "read", rel: "a.md", offset: 0, length: 1 }, { op: "watch", rel: "" }]) {
        assert.deepEqual((await world.answer({ session: who, root, ...body })).body, { error: "NotFound" }, body.op);
      }
    }
    assert.deepEqual((await world.answer({ op: "pick", session, rel: "", hidden: false })).body, { error: "Interrupted" });
    assert.deepEqual(unsequenced(world.events(session)), [{ op: "rescan", watch }, { op: "roots" }]);
    assert.deepEqual(world.resolved, []);
    assert.equal(world.link.runs, 0);
  });
});

describe("a root replaced after it was added (MS21)", { skip: process.platform === "win32" && "Windows is off this round (LF23)" }, () => {
  it("is refused after the reconnect and shown missing", async (t) => {
    const world = await setup(t);
    const session = await world.hello(MACHINE);
    const root = await addNotes(world, session);
    assert.equal((await world.answer({ op: "list", session, root, rel: "" })).body.ok, true);
    world.tree[ROOT] = { to: "/srv/data" };
    world.link.client = fakeClient(world.tree);
    assert.deepEqual((await world.answer({ op: "list", session, root, rel: "" })).body, { error: "PermissionDenied" });
    assert.deepEqual((await world.answer({ op: "roots", session })).body.roots[0].missing, true);
  });

  it("refuses a symlink out of the root", async (t) => {
    const world = await setup(t);
    const session = await world.hello(MACHINE);
    const root = await addNotes(world, session);
    assert.deepEqual((await world.answer({ op: "read", session, root, rel: "out/passwd", offset: 0, length: 4 })).body, { error: "PermissionDenied" });
  });
});

describe("a machine folder's watch (MS24)", { skip: process.platform === "win32" && "Windows is off this round (LF23)" }, () => {
  it("announces a remote file within two polls and stops on unwatch", async (t) => {
    const world = await setup(t);
    const session = await world.hello(MACHINE);
    const root = await addNotes(world, session);
    world.events(session);
    const { watch } = (await world.answer({ op: "watch", session, root, rel: "" })).body;
    assert.ok(watch > 2 ** 32);
    world.tree[`${ROOT}/new.md`] = file("new");
    await world.clock.advance(10_000);
    const changed = world.events(session).filter((event) => event.op === "changed");
    assert.deepEqual(changed.map(({ watch: id, names }) => ({ id, names })), [{ id: watch, names: ["new.md"] }]);
    assert.deepEqual((await world.answer({ op: "unwatch", session, watch })).body, { ok: true });
    assert.equal(world.clock.pending(), 0);
    assert.deepEqual((await world.answer({ op: "unwatch", session, watch })).body, { error: "NotFound" });
  });

  it("answers NoSpace past the machine's cap", async (t) => {
    const world = await setup(t, { limits: { perMachine: 1 } });
    const session = await world.hello(MACHINE);
    const root = await addNotes(world, session);
    assert.equal((await world.answer({ op: "watch", session, root, rel: "" })).body.ok, true);
    assert.deepEqual((await world.answer({ op: "watch", session, root, rel: "sub" })).body, { error: "NoSpace" });
    assert.deepEqual((await world.answer({ op: "watch", session, root, rel: "a.md" })).body, { error: "NotADirectory" });
  });
});

describe("no remote path, host or user leaves main (MS23)", { skip: process.platform === "win32" && "Windows is off this round (LF23)" }, () => {
  it("keeps every answer and event of a full session free of them", async (t) => {
    const world = await setup(t);
    const session = await world.hello(MACHINE);
    await world.answer({ op: "pick", session, rel: "", hidden: false });
    await world.answer({ op: "pick", session, rel: "nope", hidden: false });
    await world.answer({ op: "addRoot", session, rel: "../.." });
    const root = await addNotes(world, session);
    for (const rel of ["", "sub", "out", "dangling", "nope", "in-dir"]) {
      await world.answer({ op: "list", session, root, rel });
      await world.answer({ op: "stat", session, root, rel });
      await world.answer({ op: "read", session, root, rel, offset: 0, length: 10 });
    }
    const { watch } = (await world.answer({ op: "watch", session, root, rel: "sub" })).body;
    delete world.tree[`${ROOT}/sub`];
    await world.clock.advance(5000);
    await flush();
    world.events(session);
    await world.answer({ op: "unwatch", session, watch });
    await world.answer({ op: "roots", session });
    const text = JSON.stringify(world.seen);
    assert.ok(world.seen.length > 20);
    assert.doesNotMatch(text, LEAK);
  });
});

it("a local Connector save refusal reaches the page with its OS reason", async (t) => {
  const fs = require("node:fs");
  const path = require("node:path");
  const { createEditOps } = await import("../native/hostFsEdits.mjs");
  const { fsFail } = await import("../native/.generated/hostfs/fs-errors.mjs");
  // The real path: macOS's tmpdir is under the /var link and Windows's may be an 8.3 short name, and
  // saveLanding refuses either before the injected save runs.
  const real = fs.realpathSync.native(fs.mkdtempSync(path.join(require("node:os").tmpdir(), "local-refusal-")));
  t.after(() => fs.rmSync(real, { recursive: true, force: true }));
  const edits = createEditOps({
    roots: { access: async () => ({ real, allowEdits: true }) },
    spaces: { refusesSave: () => false },
    enqueue: (_, task) => task(),
    ops: { save() { throw Object.assign(fsFail("PermissionDenied"), { why: "os" }); } },
  });
  const request = { root: LOCAL_ID, rel: "a.md", expect: null, create: true, overwrite: false };
  const saves = { take: () => ({ commit: request }), drop() {} };
  assert.deepEqual(await edits.write({ saves }, request), { error: "PermissionDenied", why: "os" });
});
