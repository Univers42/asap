// A machine root refuses every host action with `why: "machine"` whatever the frame sends, except a
// relative copy, which names no machine path (ADR 0109, ruling WB4 WB8).
const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const { MACHINE, setup, addNotes } = require("./support/machine-fs-world.js");

describe("host actions on a machine root (ADR 0109 WB8)", { skip: process.platform === "win32" && "Windows is off this round (LF23)" }, () => {
  async function world(t) {
    const copied = [];
    const called = [];
    const host = {
      copyText: (text) => copied.push(text),
      reveal: (real) => called.push(["reveal", real]),
      openTerminal: async (real) => { called.push(["openTerminal", real]); return true; },
      openInBrowser: async (real) => called.push(["openInBrowser", real]),
    };
    const built = await setup(t, { host });
    return { ...built, copied, called };
  }

  it("refuses reveal, an absolute copy, a terminal and Open in Browser (ADR 0117 HL14) from the machine's session, and a local one cannot name the root (MW71)", async (t) => {
    const machine = await world(t);
    const scoped = await machine.hello(MACHINE);
    const root = await addNotes(machine, scoped);
    const local = await machine.hello();
    for (const body of [{ op: "reveal", rel: "a.md" }, { op: "openTerminal", rel: "" }, { op: "copyPath", rel: "a.md", relative: false }, { op: "openInBrowser", rel: "a.md" }]) {
      assert.deepEqual(await machine.answer({ ...body, session: scoped, root }), { status: 200, body: { error: "Unsupported", why: "machine" } }, body.op);
      assert.deepEqual((await machine.answer({ ...body, session: local, root })).body, { error: "NotFound" }, `${body.op} from local`);
    }
    assert.deepEqual([machine.copied, machine.called], [[], []]);
  });

  // ADR 0109 U3: Source Control serves folders of this computer only; a machine root is never run on.
  it("refuses every git and task op on a machine root", async (t) => {
    const machine = await world(t);
    const session = await machine.hello(MACHINE);
    const root = await addNotes(machine, session);
    const bodies = [
      { op: "gitStatus" }, { op: "gitLog" }, { op: "gitDiff", rel: "a.md", staged: false },
      { op: "gitStage", rels: ["a.md"] }, { op: "gitUnstage", rels: ["a.md"] }, { op: "gitCommit", message: "m" },
      // ADR 0109 U4: the Run panel lists and runs on folders of this computer only.
      { op: "tasks" }, { op: "runTask", id: 0, listHash: "0".repeat(64) },
    ];
    for (const body of bodies) {
      assert.deepEqual(await machine.answer({ ...body, session, root }), { status: 200, body: { error: "Unsupported", why: "machine" } }, body.op);
    }
  });

  it("copies a relative path of a machine root, refusing a control character", async (t) => {
    const machine = await world(t);
    const session = await machine.hello(MACHINE);
    const root = await addNotes(machine, session);
    assert.deepEqual((await machine.answer({ op: "copyPath", session, root, rel: "sub/a.md", relative: true })).body, { ok: true });
    assert.deepEqual((await machine.answer({ op: "copyPath", session, root, rel: "", relative: true })).body, { ok: true });
    const unsafe = await machine.answer({ op: "copyPath", session, root, rel: "a\u001b.md", relative: true });
    assert.deepEqual(unsafe.body, { error: "PermissionDenied", why: "unsafe-name" });
    assert.deepEqual(machine.copied, ["sub/a.md", "."]);
  });

  // A machine file's tab frame is its own page in that machine's scope (desktopFilesPage(machine)),
  // a second session beside the folder section's, so its tab menu's relative copy reaches main from
  // there; the same ask from a This computer frame names a root out of its scope (MW71).
  it("copies a relative path of a machine root asked from the file tab's own machine session", async (t) => {
    const machine = await world(t);
    const root = await addNotes(machine, await machine.hello(MACHINE));
    const tab = await machine.hello(MACHINE);
    const local = await machine.hello();
    assert.deepEqual((await machine.answer({ op: "copyPath", session: tab, root, rel: "sub/a.md", relative: true })).body, { ok: true });
    assert.deepEqual((await machine.answer({ op: "copyPath", session: local, root, rel: "sub/a.md", relative: true })).body, { error: "NotFound" });
    assert.deepEqual(machine.copied, ["sub/a.md"]);
  });
});
