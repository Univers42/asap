"use strict";

// LP2 / LP3 / LP13 / QC3: one function decides whether a window belongs to the process ASAP
// launched, and the close target adds its shape rules on top. Pure fakes for the X server; a fake
// /proc tree for the start-time reads.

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
  runs: async () => true, bootId: async () => "boot-a", host: "host-a", clientPid: async () => null, ...over,
});

function fakeProc({ procs = [] } = {}) {
  const dir = path.join(root, `proc${n++}`);
  const put = (file, content) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, content); };
  put(path.join(dir, "sys/kernel/random/boot_id"), "boot-a\n");
  for (const p of procs) {
    put(path.join(dir, String(p.pid), "stat"), `${p.pid} (kate) ${p.state ?? "S"} 1 1 1 0 -1 0 0 0 0 0 0 0 0 0 20 0 1 0 ${p.start} 0 0\n`);
  }
  return dir;
}

// fakeX11 with XRes 1.2: the server names `probePid` for the window main makes to check its own
// pid, and `windowPid` for every other window.
function withXres(x, { probePid, windowPid = 4242 }) {
  const PROBE = 0x200001;
  const pidReply = (pid) => {
    const r = Buffer.alloc(48);
    r.writeUInt32LE(1, 8);
    r.writeUInt32LE(2, 36);
    r.writeUInt32LE(4, 40);
    r.writeUInt32LE(pid, 44);
    return r;
  };
  return Object.assign(x, {
    root: 0x1d,
    queryExtension: async () => ({ present: true, major: 140 }),
    request: async (major, minor, body) => {
      if (minor === 0) { const r = Buffer.alloc(32); r.writeUInt16LE(1, 8); r.writeUInt16LE(2, 10); return r; }
      return pidReply(body.readUInt32LE(4) === PROBE ? probePid : windowPid);
    },
    createWindow: async () => PROBE,
    destroyWindow: async () => {},
  });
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

  it("LP3: refuses a window with no _NET_WM_PID that the X server gives another process, host or boot", async () => {
    const { ownsWindow } = await load();
    const x = () => fakeX11({ pid: null });
    assert.equal(await ownsWindow(x(), ATOMS, W, RECORD, deps({ clientPid: async () => 777 })), false);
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
});

describe("window ownership against /proc (LP2, LP13)", LINUX_ONLY, () => {
  it("T-LP2c: refuses when the recorded pid is alive with another start time", async () => {
    const { ownsWindow, ownerDeps } = await load();
    const reused = fakeProc({ procs: [{ pid: 4242, start: 999 }] });
    assert.equal(await ownsWindow(fakeX11(), ATOMS, W, RECORD, ownerDeps({ procDir: reused, host: "host-a" })), false);
    const same = fakeProc({ procs: [{ pid: 4242, start: 100 }] });
    assert.equal(await ownsWindow(fakeX11(), ATOMS, W, RECORD, ownerDeps({ procDir: same, host: "host-a" })), true);
  });

  it("LP13: refuses the record's window that names no pid when the X server's pids are not main's", async () => {
    const { ownsWindow, ownerDeps } = await load();
    const procDir = fakeProc({ procs: [{ pid: 4242, start: 100 }] });
    const owned = (probePid) =>
      ownsWindow(withXres(fakeX11({ pid: null }), { probePid }), ATOMS, W, RECORD, ownerDeps({ procDir, host: "host-a" }));
    assert.equal(await owned(process.pid + 1), false, "ASAP in its own pid namespace: XRes 4242 is another process");
    assert.equal(await owned(process.pid), true, "XRes pids are main's: the server's 4242 is the record's");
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
