// A session names only the roots in its own scope (ruling machines-writes MW71): a "This computer"
// frame sees the local roots, a machine frame sees that machine's roots. A root outside the scope
// is answered like an unknown one, before any local resolve or machine dial.
const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const { MACHINE, LOCAL_ID, setup, addNotes } = require("./support/machine-fs-world.js");

const OPS = [
  { op: "list", rel: "" },
  { op: "stat", rel: "a.md" },
  { op: "read", rel: "a.md", offset: 0, length: 5 },
  { op: "watch", rel: "" },
  { op: "write", rel: "a.md", data: "", offset: 0, total: 0, expect: null, create: true, overwrite: false },
  { op: "mkdir", rel: "x" },
  { op: "rename", rel: "a.md", to: "b.md", overwrite: false },
  { op: "move", rel: "a.md", toDir: "sub" },
  { op: "delete", rel: "a.md", recursive: false },
  { op: "clip", rel: "a.md", mode: "copy" },
  { op: "paste", toDir: "" },
  { op: "duplicate", rel: "a.md" },
  { op: "allowEdits" },
  { op: "makeReadOnly" },
  { op: "asWorkspace" },
  { op: "removeRoot" },
  { op: "pageOf", rel: "a.md" },
  { op: "copyPath", rel: "a.md", relative: true },
];

describe("a session names only its own scope's roots (MW71)", { skip: process.platform === "win32" && "Windows is off this round (LF23)" }, () => {
  it("refuses a machine frame naming a local root before any fs call", async (t) => {
    const world = await setup(t);
    const session = await world.hello(MACHINE);
    const runs = world.link.runs;
    for (const request of OPS) {
      assert.deepEqual((await world.answer({ ...request, session, root: LOCAL_ID })).body, { error: "NotFound" }, request.op);
    }
    assert.deepEqual(world.resolved, []);
    assert.equal(world.link.runs, runs);
  });

  it("refuses a This computer frame naming a machine root before any fs call", async (t) => {
    const world = await setup(t);
    const root = await addNotes(world, await world.hello(MACHINE));
    const session = await world.hello();
    const runs = world.link.runs;
    for (const request of OPS) {
      assert.deepEqual((await world.answer({ ...request, session, root })).body, { error: "NotFound" }, request.op);
    }
    assert.deepEqual(world.resolved, []);
    assert.equal(world.link.runs, runs);
    assert.ok(world.store.find(root), "the machine root is still stored");
  });

  it("still serves each frame its own roots", async (t) => {
    const world = await setup(t);
    const machine = await world.hello(MACHINE);
    const root = await addNotes(world, machine);
    const local = await world.hello();
    assert.equal((await world.answer({ op: "list", session: machine, root, rel: "" })).body.ok, true);
    assert.equal((await world.answer({ op: "list", session: local, root: LOCAL_ID, rel: "" })).body.ok, true);
  });
});
