"use strict";
// MS9 in the files frame: a machine that never answers READ must not hold up this computer's
// folders, and the hung reads end at the link's 10 s deadline with the ssh child killed. The link
// runs on a fake clock over a fake ssh child; machine-link.test.js covers the deadline alone.
const test = require("node:test");
const assert = require("node:assert/strict");
const { flush } = require("./support/fake-clock.js");
const { serveSftp } = require("./support/fake-ssh-child.js");
const { open } = require("./support/machine-link-harness.js");
const { MACHINE, LOCAL_ID, setup } = require("./support/machine-fs-world.js");

const SKIP = { skip: process.platform === "win32" && "Windows is off this round (LF23)" };

// The local answer in real time: a local op stuck behind the hung reads would miss the second.
// Caveat: a machine under heavy load could take over 1 s for one local list and fail this falsely;
// a local op really queued behind the reads waits the full 10 s, so the margin is wide.
const withinASecond = (answer) => Promise.race([
  answer,
  new Promise((resolve) => { setTimeout(resolve, 1000, "still waiting after 1 s").unref(); }),
]);

test("MS9: while two machine READs hang, a local list answers at once; the reads end at 10 s with the child killed", SKIP, async (t) => {
  let hung = 0;
  const { link, clock, fake } = await open(t, { script: serveSftp({ read: () => { hung += 1; } }) });
  await flush();
  assert.equal(link.state().state, "ready");
  const w = await setup(t, { link, clock });
  const { id } = await w.store.add({ machine: MACHINE, path: "/r", label: "r" });
  const session = await w.hello(MACHINE);
  const reads = [0, 1].map(() => w.answer({ op: "read", session, root: id, rel: "a.txt", offset: 0, length: 5 }));
  await flush();
  assert.equal(hung, 2, "both reads are waiting on READ itself");
  // MW71: only an unscoped session names a local root, so the list comes from this computer's frame.
  const plain = await w.hello();
  const local = await withinASecond(w.answer({ op: "list", session: plain, root: LOCAL_ID, rel: "" }));
  assert.deepEqual(local.body.entries?.map((entry) => entry.name), ["here.md"]);
  await clock.advance(9999);
  assert.deepEqual(fake.calls[0].child.signals, []);
  await clock.advance(1);
  assert.deepEqual(fake.calls[0].child.signals, ["SIGKILL"]);
  assert.deepEqual(await Promise.all(reads), [0, 1].map(() => ({ status: 200, body: { error: "Interrupted" } })));
});
