"use strict";

// LP2 / LP3 / LP13 / QC3: one function decides whether a window belongs to the process ASAP
// launched, and the close target adds its shape rules on top. Pure fakes for the X server; a fake
// /proc tree for the start-time and namespace reads.

const { describe, it, before, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { pathToFileURL } = require("node:url");

const load = () => import(pathToFileURL(path.join(__dirname, "..", "native", "programOwner.mjs")).href);
const LINUX_ONLY = { skip: process.platform !== "linux" ? "reads /proc" : false };
const ATOMS = { _NET_WM_PID: 300, WM_PROTOCOLS: 301, WM_DELETE_WINDOW: 302 };
const WM_CLIENT_MACHINE = 36;
const WM_TRANSIENT_FOR = 68;
const W = 0x400001;
const RECORD = Object.freeze({ id: "kate", name: "Kate", pid: 4242, start: 100, bootId: "boot-a", token: "t", after: 0 });
let root;
let n = 0;

before(() => { root = fs.mkdtempSync(path.join(os.tmpdir(), "program-owner-")); });
after(() => fs.rmSync(root, { recursive: true, force: true }));

function fakeX11({ pid = [4242], machine = "host-a", transient = [], protocols = [ATOMS.WM_DELETE_WINDOW] } = {}) {
  const props = new Map([
    [ATOMS._NET_WM_PID, pid && { values: pid }],
    [WM_CLIENT_MACHINE, machine !== null && { values: Buffer.from(machine) }],
    [WM_TRANSIENT_FOR, transient && { values: transient }],
    [ATOMS.WM_PROTOCOLS, { values: protocols }],
  ]);
  const sent = [];
  return {
    sent,
    getProperty: async (w, prop) => props.get(prop) || { values: [] },
    sendEvent: async (...args) => { sent.push(args); },
  };
}

const deps = (over = {}) => ({
  runs: async () => true, bootId: async () => "boot-a", host: "host-a", clientPid: async () => null, sameNamespace: async () => true, ...over,
});

function fakeProc({ procs = [], selfNs = "pid:[1]" } = {}) {
  const dir = path.join(root, `proc${n++}`);
  const put = (file, content) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, content); };
  const link = (file, target) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.symlinkSync(target, file); };
  put(path.join(dir, "sys/kernel/random/boot_id"), "boot-a\n");
  link(path.join(dir, "self/ns/pid"), selfNs);
  for (const p of procs) {
    put(path.join(dir, String(p.pid), "stat"), `${p.pid} (kate) ${p.state ?? "S"} 1 1 1 0 -1 0 0 0 0 0 0 0 0 0 20 0 1 0 ${p.start} 0 0\n`);
    if (p.ns) link(path.join(dir, String(p.pid), "ns/pid"), p.ns);
  }
  return dir;
}

describe("window ownership (LP2, LP3, LP13)", () => {
  it("owns the launched process's window on this host while that process runs", async () => {
    const { ownsWindow } = await load();
    assert.equal(await ownsWindow(fakeX11(), ATOMS, W, RECORD, deps()), true);
  });

  it("owns nothing without a record (a hand-off launch)", async () => {
    const { ownsWindow } = await load();
    assert.equal(await ownsWindow(fakeX11(), ATOMS, W, null, deps()), false);
  });

  it("T-LP2b: refuses a same-class window from another pid", async () => {
    const { ownsWindow } = await load();
    assert.equal(await ownsWindow(fakeX11({ pid: [5151] }), ATOMS, W, RECORD, deps()), false);
  });

  it("LP3: refuses a window with no _NET_WM_PID when the X server names no client pid: it is never guessed", async () => {
    const { ownsWindow } = await load();
    assert.equal(await ownsWindow(fakeX11({ pid: null }), ATOMS, W, RECORD, deps()), false);
    assert.equal(await ownsWindow(fakeX11({ pid: [] }), ATOMS, W, RECORD, deps()), false);
  });

  // U3: Xvfb 21.1.12 answers XRes 1.2 with the host pid of a local client (`display` sets no pid).
  it("LP3: owns a window with no _NET_WM_PID when the X server names the launched process", async () => {
    const { ownsWindow } = await load();
    const xres = deps({ clientPid: async () => 4242 });
    assert.equal(await ownsWindow(fakeX11({ pid: null }), ATOMS, W, RECORD, xres), true);
    assert.equal(await ownsWindow(fakeX11({ pid: [] }), ATOMS, W, RECORD, xres), true);
  });

  it("LP3: refuses a window with no _NET_WM_PID that the X server gives another process, namespace, host or boot", async () => {
    const { ownsWindow } = await load();
    const x = () => fakeX11({ pid: null });
    assert.equal(await ownsWindow(x(), ATOMS, W, RECORD, deps({ clientPid: async () => 777 })), false);
    assert.equal(await ownsWindow(x(), ATOMS, W, RECORD, deps({ clientPid: async () => 4242, sameNamespace: async () => false })), false);
    assert.equal(await ownsWindow(fakeX11({ pid: null, machine: "elsewhere" }), ATOMS, W, RECORD, deps({ clientPid: async () => 4242 })), false);
    assert.equal(await ownsWindow(x(), ATOMS, W, RECORD, deps({ clientPid: async () => 4242, runs: async () => false })), false);
    assert.equal(await ownsWindow(x(), ATOMS, W, RECORD, deps({ clientPid: async () => 4242, bootId: async () => "boot-b" })), false);
  });

  it("refuses a window from another machine, or one that names none", async () => {
    const { ownsWindow } = await load();
    assert.equal(await ownsWindow(fakeX11({ machine: "elsewhere" }), ATOMS, W, RECORD, deps()), false);
    assert.equal(await ownsWindow(fakeX11({ machine: null }), ATOMS, W, RECORD, deps()), false);
  });

  it("reads WM_CLIENT_MACHINE with its trailing NUL", async () => {
    const { ownsWindow } = await load();
    assert.equal(await ownsWindow(fakeX11({ machine: "host-a\0" }), ATOMS, W, RECORD, deps()), true);
  });

  it("refuses once the recorded process stopped running, or the machine rebooted", async () => {
    const { ownsWindow } = await load();
    assert.equal(await ownsWindow(fakeX11(), ATOMS, W, RECORD, deps({ runs: async () => false })), false);
    assert.equal(await ownsWindow(fakeX11(), ATOMS, W, RECORD, deps({ bootId: async () => "boot-b" })), false);
  });

  it("LP3: refuses when the X server names another client pid, holds when it agrees", async () => {
    const { ownsWindow } = await load();
    assert.equal(await ownsWindow(fakeX11(), ATOMS, W, RECORD, deps({ clientPid: async () => 777 })), false);
    assert.equal(await ownsWindow(fakeX11(), ATOMS, W, RECORD, deps({ clientPid: async () => 4242 })), true);
  });

  it("LP13: refuses a window whose client sits in another pid namespace", async () => {
    const { ownsWindow } = await load();
    const other = deps({ clientPid: async () => 4242, sameNamespace: async () => false });
    assert.equal(await ownsWindow(fakeX11(), ATOMS, W, RECORD, other), false);
  });
});

describe("window ownership against /proc (LP2, LP13)", LINUX_ONLY, () => {
  it("T-LP2c: refuses when the recorded pid is alive with another start time", async () => {
    const { ownsWindow, ownerDeps } = await load();
    const reused = fakeProc({ procs: [{ pid: 4242, start: 999 }] });
    assert.equal(await ownsWindow(fakeX11(), ATOMS, W, RECORD, ownerDeps({ procDir: reused, host: "host-a" })), false);
    const same = fakeProc({ procs: [{ pid: 4242, start: 100 }] });
    assert.equal(await ownsWindow(fakeX11(), ATOMS, W, RECORD, ownerDeps({ procDir: same, host: "host-a" })), true);
  });

  it("tells a sandboxed process's namespace from ours, and refuses an unreadable one", async () => {
    const { sameNamespace } = await load();
    const procDir = fakeProc({ procs: [{ pid: 10, start: 1, ns: "pid:[1]" }, { pid: 11, start: 1, ns: "pid:[2]" }, { pid: 12, start: 1 }] });
    assert.equal(await sameNamespace(10, procDir), true);
    assert.equal(await sameNamespace(11, procDir), false);
    assert.equal(await sameNamespace(12, procDir), false);
  });
});

describe("close target (QC3, LP5)", () => {
  it("is a top-level owned window that takes WM_DELETE_WINDOW", async () => {
    const { isCloseTarget } = await load();
    assert.equal(await isCloseTarget(fakeX11(), ATOMS, W, RECORD, deps()), true);
  });

  it("is not a transient, a window without WM_DELETE_WINDOW, or a window not owned", async () => {
    const { isCloseTarget } = await load();
    assert.equal(await isCloseTarget(fakeX11({ transient: [0x400009] }), ATOMS, W, RECORD, deps()), false);
    assert.equal(await isCloseTarget(fakeX11({ protocols: [] }), ATOMS, W, RECORD, deps()), false);
    assert.equal(await isCloseTarget(fakeX11({ pid: [5151] }), ATOMS, W, RECORD, deps()), false);
  });

  it("refuses when WM_TRANSIENT_FOR cannot be read", async () => {
    const { isCloseTarget } = await load();
    const x11 = fakeX11();
    const read = x11.getProperty;
    x11.getProperty = (w, prop, type) => (prop === WM_TRANSIENT_FOR ? Promise.reject(new Error("BadWindow")) : read(w, prop, type));
    assert.equal(await isCloseTarget(x11, ATOMS, W, RECORD, deps()), false);
  });

  it("asks a window to close with WM_DELETE_WINDOW, never _NET_CLOSE_WINDOW", async () => {
    const { askToClose } = await load();
    const x11 = fakeX11();
    await askToClose(x11, ATOMS, W);
    assert.equal(x11.sent.length, 1);
    const [window, mask, event] = x11.sent[0];
    assert.equal(window, W);
    assert.equal(mask, 0);
    assert.equal(event.readUInt32LE(8), ATOMS.WM_PROTOCOLS);
    assert.equal(event.readUInt32LE(12), ATOMS.WM_DELETE_WINDOW);
  });
});
