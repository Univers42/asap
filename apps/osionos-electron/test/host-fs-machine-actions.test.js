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
    };
    const built = await setup(t, { host });
    return { ...built, copied, called };
  }

  it("refuses reveal, an absolute copy and a terminal from the machine's session and from a local one", async (t) => {
    const machine = await world(t);
    const scoped = await machine.hello(MACHINE);
    const root = await addNotes(machine, scoped);
    const local = await machine.hello();
    for (const session of [scoped, local]) {
      for (const body of [{ op: "reveal", rel: "a.md" }, { op: "openTerminal", rel: "" }, { op: "copyPath", rel: "a.md", relative: false }]) {
        const answer = await machine.answer({ ...body, session, root });
        assert.deepEqual(answer, { status: 200, body: { error: "Unsupported", why: "machine" } }, `${body.op} from ${session === scoped ? "scoped" : "local"}`);
      }
    }
    assert.deepEqual([machine.copied, machine.called], [[], []]);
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

  // A machine file's tab frame is an unscoped page (DESKTOP_FILES_PAGE), so its tab menu's
  // relative copy reaches main from a local session.
  it("copies a relative path of a machine root asked from a local session", async (t) => {
    const machine = await world(t);
    const root = await addNotes(machine, await machine.hello(MACHINE));
    const local = await machine.hello();
    assert.deepEqual((await machine.answer({ op: "copyPath", session: local, root, rel: "sub/a.md", relative: true })).body, { ok: true });
    assert.deepEqual(machine.copied, ["sub/a.md"]);
  });
});
