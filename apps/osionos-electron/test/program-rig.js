"use strict";

// PP4, PP5, PP6, PP7c, PP8, PP13, PP14 need separate clients so X11 tracks ownership,
// event masks and focus as it would with a real program and window manager.
const { before, after, beforeEach, afterEach } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const { spawn, spawnSync } = require("node:child_process");

const hasXvfb = process.platform === "linux" && spawnSync("Xvfb", ["-help"], { stdio: "ignore" }).error === undefined;
const XVFB = { skip: hasXvfb ? false : "needs Xvfb (Linux)" };

// Caveat: on a heavily loaded host, an event delayed beyond two seconds looks lost.
async function until(fn, what) {
  for (let i = 0; i < 80; i += 1) {
    if (await fn()) return;
    await new Promise((r) => setTimeout(r, 25));
  }
  assert.fail(`timed out waiting for ${what}`);
}

function programRig(first) {
  const rig = {};
  let server;
  let display;
  before(async () => {
    for (let n = first; n < first + 20 && !display; n += 1) {
      if (fs.existsSync(`/tmp/.X11-unix/X${n}`) || fs.existsSync(`/tmp/.X${n}-lock`)) continue;
      display = `:${n}`;
      // -noreset keeps Xvfb ready between tests when the last connection closes.
      server = spawn("Xvfb", [display, "-screen", "0", "1024x768x24", "-nolisten", "tcp", "-noreset"], { stdio: "ignore" });
    }
    assert.ok(display, `no free X display from :${first}`);
    await until(() => fs.existsSync(`/tmp/.X11-unix/X${display.slice(1)}`), "Xvfb");
    rig.wire = await import("../native/x11Wire.mjs");
  });
  after(() => server?.kill());
  const clients = [];
  async function connect() {
    const x = await rig.wire.connectX11({ display });
    clients.push(x);
    return x;
  }
  beforeEach(async () => Object.assign(rig, await makeRig(connect)));
  afterEach(() => {
    for (const x of clients.splice(0)) x.close();
  });
  return rig;
}

// LP7 / LP11: what each test entry's window is matched by, as systemApps.windowMatch answers. Any
// other id is "app", whose class is declared: a window of another class is refused even from the
// launched process.
const MATCHES = {
  unknown: { cls: null, declared: false, terminal: false },
  guessed: { cls: "kate-bin", declared: false, terminal: false },
  terminal: { cls: "htop", declared: false, terminal: true },
};

async function makeRig(connect) {
  const { createProgramPanes } = await import("../native/programPanes.mjs");
  const [wm, asap, main] = await Promise.all([connect(), connect(), connect()]);
  const host = await asap.createWindow({ parent: asap.root, x: 50, y: 40, width: 800, height: 600 });
  await asap.mapWindow(host);
  const states = [];
  let next = null;
  // Every fake program is "launched" as pid 4242 on this host; `running` says whether that process
  // still runs (LP4/LP12), `carrier` whether a token-carrying process outlives it.
  const life = { running: true, carrier: false };
  const record = { id: "kate", name: "Kate", pid: 4242, start: 100, bootId: "boot", token: "t", after: 0 };
  const owner = { runs: async () => life.running, carrierAlive: async () => life.carrier, bootId: async () => "boot",
    host: os.hostname(), clientPid: async () => null, sameNamespace: async () => true };
  const createPanes = (options) => createProgramPanes({
    x11: main,
    host,
    ownPid: process.pid,
    launch: async () => { await next?.(); return { ok: true, record }; },
    windowMatch: async (id) => MATCHES[id] ?? { cls: "kate", declared: true, terminal: false },
    onState: (tabId, state) => states.push(`${tabId}:${state}`),
    scale: () => 1.5,
    // Caveat: slow clients can miss discovery or be released early with these short test deadlines.
    findMs: 1500,
    closeGraceMs: 300,
    owner,
    ...options,
  });
  const listAtom = await wm.internAtom("_NET_CLIENT_LIST");
  const publish = (windows) => wm.changeProperty(wm.root, listAtom, 33, windows);
  // Xvfb reuses client IDs, so stale entries would hide the next test's new window.
  await publish([]);
  const program = programFactory(connect, wm, publish);
  return { wm, asap, main, host, program, publish, createPanes, states, life, owner, record, launching: (fn) => { next = fn; },
    containers: () => containers(main), connect };
}

function programFactory(connect, wm, publish) {
  const listed = [];
  const atom = (n) => wm.internAtom(n);
  // `null` leaves a property unset; `type` names _NET_WM_WINDOW_TYPE_* suffixes; `map: false` with
  // `list: false` is a group leader a toolkit never shows (U4).
  return async function program({ cls = "kate", pid = [4242], machine = os.hostname(), type, transient, extents, deleteProtocol = true, map = true, list = true } = {}) {
    const x = await connect();
    const w = await x.createWindow({ parent: x.root, x: 100, y: 100, width: 300, height: 200 });
    if (pid !== null) await x.changeProperty(w, await atom("_NET_WM_PID"), 6, pid);
    if (machine !== null) await x.changeProperty(w, 36, 31, Buffer.from(machine));
    if (cls !== null) await x.changeProperty(w, 67, 31, Buffer.from(`${cls}\0${cls[0].toUpperCase()}${cls.slice(1)}\0`));
    if (type) await x.changeProperty(w, await atom("_NET_WM_WINDOW_TYPE"), 4, await Promise.all(type.map((t) => atom(`_NET_WM_WINDOW_TYPE_${t}`))));
    if (transient !== undefined) await x.changeProperty(w, 68, 33, [transient]);
    if (extents) await x.changeProperty(w, await atom("_GTK_FRAME_EXTENTS"), 6, extents);
    if (deleteProtocol) await x.changeProperty(w, await atom("WM_PROTOCOLS"), 4, [await atom("WM_DELETE_WINDOW")]);
    if (map) await x.mapWindow(w);
    if (list) { listed.push(w); await publish(listed); }
    return { x, w };
  };
}

async function containers(main) {
  const boxes = [];
  for (const w of (await main.queryTree(main.root)).children) {
    const cls = (await main.getProperty(w, 67, 31)).values.toString("latin1");
    if (cls.startsWith("asap-program")) boxes.push(w);
  }
  return boxes;
}

module.exports = { XVFB, programRig, until };
