"use strict";
// A machine session's files API over real OpenSSH and a private loopback sshd: a root swapped for
// a symlink after it was added stays refused across a real reconnect and then shows missing
// (MS21), a watch sees a file created on the machine (MS24), and a PDF opens in the web tab (BF13).
// host-fs-machines.test.js and machine-open.test.js cover the same flows over fakes.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { startSshd, sshdSkipReason } = require("./support/sshd-fixture.js");
const { defer } = require("./support/defer.js");
const { MACHINE, setup } = require("./support/machine-fs-world.js");

const SKIP = { skip: sshdSkipReason() ?? false, timeout: 30_000 };
const CHILD_ENV = { PATH: process.env.PATH, HOME: process.env.HOME };
const REAL_TIMERS = { setTimeout, clearTimeout };
const REFUSED = { error: "PermissionDenied" };

// Caveat: polled every 50 ms with a wall-clock bound, so a slow runner can miss a reconnect that
// would have come; the bounds (9 s reconnect, 5 s watch) are several times the measured 1.6 s / 0.5 s.
async function until(check, ms, what) {
  const deadline = Date.now() + ms;
  while (!(await check())) {
    if (Date.now() > deadline) throw new Error(`no ${what} after ${ms} ms`);
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

async function realLink(t) {
  const sshd = await startSshd();
  defer(t, () => sshd.stop());
  const { createMachineLink } = await import("../native/machineLink.mjs");
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "asap-machine-fs-data-"));
  defer(t, () => fs.rmSync(dataDir, { recursive: true, force: true }));
  const machine = { id: MACHINE, ssh: { user: os.userInfo().username, port: sshd.port, routes: [{ id: "r1", name: "Route r1", host: "127.0.0.1" }], hostKeys: [sshd.hostKeyLine] } };
  const link = createMachineLink({ machine, dataDir, env: CHILD_ENV, extraArgs: sshd.identityArgs });
  defer(t, () => link.stop());
  await until(() => link.state().state === "ready", 9000, "ready link");
  return { link, dataDir };
}

function folders(t) {
  const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "asap-machine-fs-")));
  defer(t, () => fs.rmSync(base, { recursive: true, force: true }));
  const root = path.join(base, "root");
  fs.mkdirSync(root);
  fs.writeFileSync(path.join(root, "a.md"), "inside");
  fs.mkdirSync(path.join(base, "elsewhere"));
  fs.writeFileSync(path.join(base, "elsewhere", "a.md"), "elsewhere");
  return { base, root };
}

async function machineWorld(t, options = {}) {
  const { link, dataDir } = await realLink(t);
  const world = await setup(t, { link, ...options });
  const { base, root } = folders(t);
  const { id } = await world.store.add({ machine: MACHINE, path: root, label: "root" });
  const session = await world.hello(MACHINE);
  return { ...world, dataDir, base, root, id, session };
}

// The ssh child the link is using now, killed as a dropped network would: the link sees it lost.
async function killSsh(dataDir) {
  const { pidFile, readCmdline } = await import("../native/machinePids.mjs");
  const pids = fs.readFileSync(pidFile(dataDir, MACHINE), "utf8").split("\n").filter(Boolean).map(Number);
  const ours = [];
  for (const pid of pids) if ((await readCmdline(pid))?.includes(`HostKeyAlias=asap-${MACHINE}`)) ours.push(pid);
  assert.equal(ours.length, 1);
  process.kill(ours[0], "SIGKILL");
}

test("MS21: a root swapped for a symlink is refused before and after a real reconnect, then shown missing", SKIP, async (t) => {
  const w = await machineWorld(t);
  const range = (op) => (op === "read" ? { offset: 0, length: 64 } : {});
  const ask = (op, rel = "") => w.answer({ op, session: w.session, root: w.id, rel, ...range(op) }).then((reply) => reply.body);
  const missing = async () => (await w.answer({ op: "roots", session: w.session })).body.roots[0].missing;
  assert.deepEqual((await ask("list")).entries.map((entry) => entry.name), ["a.md"]);
  fs.renameSync(w.root, path.join(w.base, "old"));
  fs.symlinkSync("elsewhere", w.root);
  for (const op of ["list", "stat", "read"]) assert.deepEqual(await ask(op, op === "list" ? "" : "a.md"), REFUSED, op);
  assert.equal(await missing(), false, "the same connection keeps the cached root check");
  const states = [];
  const off = w.link.onState((status) => states.push(status.state));
  defer(t, off);
  await killSsh(w.dataDir);
  await until(() => states.includes("offline") && w.link.state().state === "ready", 9000, "reconnect");
  for (const op of ["list", "stat", "read"]) assert.deepEqual(await ask(op, op === "list" ? "" : "a.md"), REFUSED, op);
  assert.equal(await missing(), true);
});

test("MS24: a watch on a machine folder announces a file created there", SKIP, async (t) => {
  const w = await machineWorld(t, { clock: REAL_TIMERS, limits: { intervalMs: 200 } });
  w.events(w.session);
  const { watch } = (await w.answer({ op: "watch", session: w.session, root: w.id, rel: "" })).body;
  fs.writeFileSync(path.join(w.root, "new.md"), "new");
  let changed = [];
  await until(() => { changed.push(...w.events(w.session).filter((event) => event.op === "changed")); return changed.length > 0; }, 5000, "changed event");
  changed = changed.map(({ watch: id, names }) => ({ id, names }));
  assert.deepEqual(changed, [{ id: watch, names: ["new.md"] }]);
  assert.deepEqual((await w.answer({ op: "unwatch", session: w.session, watch })).body, { ok: true });
});

test("BF13: a PDF on the machine opens in the web tab from one read over real OpenSSH", SKIP, async (t) => {
  const { createPreviewRegistry, tokenOf } = require("../desktop-browser-preview.js");
  const previews = createPreviewRegistry();
  defer(t, () => previews.killAll());
  const w = await machineWorld(t, { host: { previewBuffer: previews.reserve } });
  const doc = Buffer.alloc(3 << 20, 0x20);
  doc.write("%PDF-1.7\n");
  fs.writeFileSync(path.join(w.root, "doc.pdf"), doc);
  const opened = (await w.answer({ op: "open", session: w.session, root: w.id, rel: "doc.pdf" })).body;
  assert.equal(opened.viewer, "browser");
  assert.ok(previews.entryOf(tokenOf(opened.url)).buffer.equals(doc));
  assert.equal(w.link.state().state, "ready");
});
