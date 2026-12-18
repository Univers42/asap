"use strict";

// The X-Resource client-id query a program tab uses to cross-check a window's _NET_WM_PID (devil
// ruling S9 LP3): the request bytes, the reply walk, and the answer from a real Xvfb.

const { describe, it, before, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawn, spawnSync } = require("node:child_process");
const { pathToFileURL } = require("node:url");

const load = () => import(pathToFileURL(path.join(__dirname, "..", "native", "x11Res.mjs")).href);
const hasXvfb = process.platform === "linux" && spawnSync("Xvfb", ["-help"], { stdio: "ignore" }).error === undefined;
const XVFB = { skip: hasXvfb ? false : "needs Xvfb (Linux)" };

function idValue(client, mask, value) {
  const head = Buffer.alloc(12);
  head.writeUInt32LE(client, 0);
  head.writeUInt32LE(mask, 4);
  head.writeUInt32LE(value.length, 8);
  return Buffer.concat([head, value]);
}
function reply(...values) {
  const head = Buffer.alloc(32);
  head[0] = 1;
  head.writeUInt32LE(values.length, 8);
  return Buffer.concat([head, ...values]);
}
const u32 = (n) => { const b = Buffer.alloc(4); b.writeUInt32LE(n, 0); return b; };

describe("the X-Resource client-id request and reply", () => {
  it("asks for the pid of the client that owns one window", async () => {
    const { clientIdsRequest } = await load();
    const body = clientIdsRequest(0x400001);
    assert.deepEqual([...body], [1, 0, 0, 0, 0x01, 0x00, 0x40, 0x00, 2, 0, 0, 0]);
  });

  it("reads the pid entry past an entry of another kind", async () => {
    const { clientIdsPid } = await load();
    assert.equal(clientIdsPid(reply(idValue(0x400000, 1, Buffer.alloc(0)), idValue(0x400000, 2, u32(4242)))), 4242);
  });

  it("gives no pid for an empty reply, a zero-length value or a truncated one", async () => {
    const { clientIdsPid } = await load();
    assert.equal(clientIdsPid(reply()), null);
    assert.equal(clientIdsPid(reply(idValue(0x400000, 2, Buffer.alloc(0)))), null);
    assert.equal(clientIdsPid(reply(idValue(0x400000, 2, u32(77))).subarray(0, 40)), null);
  });

  it("gives no pid when the connection has no X-Resource", async () => {
    const { windowClientPid } = await load();
    assert.equal(await windowClientPid({ queryExtension: async () => ({ present: false, major: 0 }) }, 0x400001), null);
    assert.equal(await windowClientPid({}, 0x400001), null, "a connection with no extension query is no XRes, not a throw");
  });
});

// A connection with XRes 1.2 whose server names `probePid` for the window main makes to check
// itself, and `windowPid` for every other window.
const PROBE = 0x200001;
function xresServer({ probePid, windowPid = 4242, createFails = false } = {}) {
  const made = [];
  const gone = [];
  return {
    made, gone, root: 0x1d,
    queryExtension: async () => ({ present: true, major: 140 }),
    request: async (major, minor, body) => {
      if (minor === 0) { const r = Buffer.alloc(32); r.writeUInt16LE(1, 8); r.writeUInt16LE(2, 10); return r; }
      const pid = body.readUInt32LE(4) === PROBE ? probePid : windowPid;
      return pid === null ? reply() : reply(idValue(0, 2, u32(pid)));
    },
    createWindow: async () => { if (createFails) throw new Error("BadAlloc"); made.push(PROBE); return PROBE; },
    destroyWindow: async (w) => { gone.push(w); },
  };
}

describe("the X-Resource pids are trusted only in main's own pid namespace (LP13)", () => {
  it("answers a window's pid once the server names this process as the owner of main's own window", async () => {
    const { windowClientPid } = await load();
    const x = xresServer({ probePid: process.pid });
    assert.equal(await windowClientPid(x, 0x400001), 4242);
    assert.equal(await windowClientPid(x, 0x400002), 4242);
    assert.deepEqual(x.made, [PROBE], "one check per connection");
    assert.deepEqual(x.gone, [PROBE], "the check window does not stay");
  });

  it("answers no pid for any window when the server names another pid, or none, for main's own window", async () => {
    const { windowClientPid } = await load();
    for (const probePid of [process.pid + 1, null]) {
      const x = xresServer({ probePid });
      assert.equal(await windowClientPid(x, 0x400001), null, `probe answered ${probePid}`);
      assert.deepEqual(x.gone, [PROBE]);
    }
  });

  it("answers no pid when main cannot make its check window", async () => {
    const { windowClientPid } = await load();
    assert.equal(await windowClientPid(xresServer({ probePid: process.pid, createFails: true }), 0x400001), null);
  });
});

describe("the X-Resource client-id query against a real X server", XVFB, () => {
  let server;
  let display;

  before(async () => {
    for (let n = 160; n < 180 && !display; n += 1) {
      if (fs.existsSync(`/tmp/.X11-unix/X${n}`) || fs.existsSync(`/tmp/.X${n}-lock`)) continue;
      server = spawn("Xvfb", [`:${n}`, "-screen", "0", "640x480x24", "-nolisten", "tcp", "-noreset"], { stdio: "ignore" });
      display = `:${n}`;
    }
    for (let i = 0; i < 100 && !fs.existsSync(`/tmp/.X11-unix/X${display.slice(1)}`); i += 1) await new Promise((r) => setTimeout(r, 50));
  });
  after(() => server?.kill());

  it("names this process as the owner of a window it made", async () => {
    const { connectX11 } = await import(pathToFileURL(path.join(__dirname, "..", "native", "x11Wire.mjs")).href);
    const { windowClientPid } = await load();
    const x = await connectX11({ display, xauthority: path.join(os.tmpdir(), "no-such-xauthority") });
    try {
      const w = await x.createWindow({ parent: x.root, x: 0, y: 0, width: 50, height: 50 });
      assert.equal(await windowClientPid(x, w), process.pid);
      assert.equal(await windowClientPid(x, 0x7ffffff), null, "an id in no connected client's range names no one");
    } finally {
      x.close();
    }
  });
});
