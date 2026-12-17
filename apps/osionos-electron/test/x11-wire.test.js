"use strict";

// The X11 client main uses to hold a program's window inside a pane (Linux, X11 sessions):
// the display name, the cookie, and the requests the program panes need, against a real Xvfb.

const { describe, it, before, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawn, spawnSync } = require("node:child_process");
const { pathToFileURL } = require("node:url");

const load = (file) => import(pathToFileURL(path.join(__dirname, "..", "native", file)).href);
const hasXvfb = process.platform === "linux" && spawnSync("Xvfb", ["-help"], { stdio: "ignore" }).error === undefined;
const XVFB = { skip: hasXvfb ? false : "needs Xvfb (Linux)" };

function authEntry(family, address, number, name, data) {
  const field = (b) => Buffer.concat([Buffer.from([b.length >> 8, b.length & 0xff]), b]);
  return Buffer.concat([Buffer.from([family >> 8, family & 0xff]), field(Buffer.from(address)), field(Buffer.from(number)), field(Buffer.from(name)), field(data)]);
}

describe("display name and cookie", () => {
  it("encodes a 32-bit ClientMessage: type, window, message type, then data", async () => {
    const { clientMessage } = await load("x11Wire.mjs");
    const e = clientMessage(0x400003, 0x155, 2, 7);
    assert.equal(e.length, 32);
    assert.deepEqual([e[0], e[1]], [33, 32]);
    assert.deepEqual([e.readUInt32LE(4), e.readUInt32LE(8), e.readUInt32LE(12), e.readUInt32LE(16), e.readUInt32LE(28)], [0x400003, 0x155, 2, 7, 0]);
  });

  it("reads a local display and refuses a network one", async () => {
    const { parseDisplay } = await load("x11Wire.mjs");
    assert.deepEqual(parseDisplay(":0"), { number: "0", path: "/tmp/.X11-unix/X0" });
    assert.deepEqual(parseDisplay(":12.0"), { number: "12", path: "/tmp/.X11-unix/X12" });
    assert.deepEqual(parseDisplay("unix:3"), { number: "3", path: "/tmp/.X11-unix/X3" });
    assert.equal(parseDisplay("example.org:0"), null);
    assert.equal(parseDisplay("localhost:10.0"), null);
    assert.equal(parseDisplay(""), null);
    assert.equal(parseDisplay(undefined), null);
    assert.equal(parseDisplay(":0/../../etc"), null);
  });

  it("takes the MIT cookie of this host and display, or a wildcard one", async () => {
    const { cookieFor } = await load("x11Wire.mjs");
    const mine = Buffer.alloc(16, 7);
    const file = Buffer.concat([
      authEntry(256, "otherhost", "0", "MIT-MAGIC-COOKIE-1", Buffer.alloc(16, 1)),
      authEntry(256, os.hostname(), "1", "MIT-MAGIC-COOKIE-1", Buffer.alloc(16, 2)),
      authEntry(256, os.hostname(), "0", "XDM-AUTHORIZATION-1", Buffer.alloc(16, 3)),
      authEntry(256, os.hostname(), "0", "MIT-MAGIC-COOKIE-1", mine),
    ]);
    assert.deepEqual(cookieFor(file, "0"), mine);
    assert.deepEqual(cookieFor(authEntry(65535, "", "4", "MIT-MAGIC-COOKIE-1", mine), "4"), mine);
    assert.equal(cookieFor(file, "9"), null);
    assert.equal(cookieFor(Buffer.from([0, 1, 0, 200]), "0"), null, "a truncated file is no cookie, not a throw");
  });
});

describe("requests against a real X server", XVFB, () => {
  let server;
  let display;

  before(async () => {
    for (let n = 140; n < 160 && !display; n += 1) {
      if (fs.existsSync(`/tmp/.X11-unix/X${n}`) || fs.existsSync(`/tmp/.X${n}-lock`)) continue;
      // -noreset: Xvfb otherwise resets when its last client leaves, and the next test's connect
      // races the reset (one run in 13 failed in 1.7 ms that way).
      server = spawn("Xvfb", [`:${n}`, "-screen", "0", "640x480x24", "-nolisten", "tcp", "-noreset"], { stdio: "ignore" });
      display = `:${n}`;
    }
    for (let i = 0; i < 100 && !fs.existsSync(`/tmp/.X11-unix/X${display.slice(1)}`); i += 1) await new Promise((r) => setTimeout(r, 50));
  });
  after(() => server?.kill());

  it("connects, names atoms and makes a window it can read back", async () => {
    const { connectX11 } = await load("x11Wire.mjs");
    const x = await connectX11({ display, xauthority: path.join(os.tmpdir(), "no-such-xauthority") });
    try {
      assert.ok(x.root > 0);
      const a = await x.internAtom("WM_PROTOCOLS");
      assert.equal(await x.internAtom("WM_PROTOCOLS"), a);
      const w = await x.createWindow({ parent: x.root, x: 10, y: 20, width: 300, height: 200 });
      const g = await x.getGeometry(w);
      assert.deepEqual([g.x, g.y, g.width, g.height], [10, 20, 300, 200]);
      await x.configureWindow(w, { x: 5, y: 6, width: 100, height: 50 });
      const h = await x.getGeometry(w);
      assert.deepEqual([h.x, h.y, h.width, h.height], [5, 6, 100, 50]);
    } finally {
      x.close();
    }
  });

  it("turns an X error into a rejection naming the request", async () => {
    const { connectX11 } = await load("x11Wire.mjs");
    const x = await connectX11({ display });
    try {
      await assert.rejects(x.reparentWindow(0x1fffffff, x.root, 0, 0), /X error 3 \(BadWindow\) on request 7/);
      assert.ok((await x.getGeometry(x.root)).width === 640, "the connection still answers after an error");
    } finally {
      x.close();
    }
  });

  it("keeps a program's window alive when the holder's connection drops (save-set)", async () => {
    const { connectX11 } = await load("x11Wire.mjs");
    const program = await connectX11({ display });
    const holder = await connectX11({ display });
    try {
      const shown = await program.createWindow({ parent: program.root, x: 0, y: 0, width: 200, height: 100 });
      const pane = await holder.createWindow({ parent: holder.root, x: 50, y: 50, width: 400, height: 300 });
      await holder.changeSaveSet(shown, true);
      await holder.reparentWindow(shown, pane, 10, 10);
      assert.equal((await program.queryTree(shown)).parent, pane);
      holder.close();
      let parent = pane;
      for (let i = 0; i < 40 && parent === pane; i += 1) {
        await new Promise((r) => setTimeout(r, 25));
        parent = (await program.queryTree(shown)).parent;
      }
      assert.equal(parent, program.root, "the server put the window back on the root instead of destroying it");
    } finally {
      program.close();
      holder.close();
    }
  });

  // KWin frames main's container, so the nearest ancestor main did not create is KWin's frame, which
  // KWin destroys with the container: the core save-set handed kate to it and kate died (2026-12-17).
  async function dieInsideAFrame(saveSet) {
    const { connectX11 } = await load("x11Wire.mjs");
    const program = await connectX11({ display });
    const wm = await connectX11({ display });
    const holder = await connectX11({ display });
    try {
      const shown = await program.createWindow({ parent: program.root, x: 0, y: 0, width: 200, height: 100 });
      const frame = await wm.createWindow({ parent: wm.root, x: 40, y: 40, width: 420, height: 320 });
      const pane = await holder.createWindow({ parent: holder.root, x: 50, y: 50, width: 400, height: 300 });
      await wm.reparentWindow(pane, frame, 0, 0);
      await saveSet(holder, shown);
      await holder.reparentWindow(shown, pane, 10, 10);
      holder.close();
      let parent = pane;
      for (let i = 0; i < 40 && parent === pane; i += 1) {
        await new Promise((r) => setTimeout(r, 25));
        parent = (await program.queryTree(shown)).parent;
      }
      return { parent, frame, root: program.root };
    } finally {
      program.close();
      wm.close();
      holder.close();
    }
  }

  it("the core save-set hands a framed holder's window to the frame (why the root target exists)", async () => {
    const { parent, frame } = await dieInsideAFrame((holder, w) => holder.changeSaveSet(w, true));
    assert.equal(parent, frame);
  });

  it("the root save-set puts the window back on the root even when the holder's window is framed", async () => {
    const { parent, root } = await dieInsideAFrame((holder, w) => holder.changeSaveSet(w, true, { root: true }));
    assert.equal(parent, root);
  });

  it("names an extension's major opcode, or says it is absent", async () => {
    const { connectX11 } = await load("x11Wire.mjs");
    const x = await connectX11({ display });
    try {
      const fixes = await x.queryExtension("XFIXES");
      assert.equal(fixes.present, true);
      assert.ok(fixes.major >= 128);
      assert.deepEqual(await x.queryExtension("NO-SUCH-EXTENSION"), { present: false, major: 0 });
    } finally {
      x.close();
    }
  });

  it("without the save-set the server destroys the held window (why the holder must insert it)", async () => {
    const { connectX11 } = await load("x11Wire.mjs");
    const program = await connectX11({ display });
    const holder = await connectX11({ display });
    try {
      const shown = await program.createWindow({ parent: program.root, x: 0, y: 0, width: 200, height: 100 });
      const pane = await holder.createWindow({ parent: holder.root, x: 50, y: 50, width: 400, height: 300 });
      await holder.reparentWindow(shown, pane, 10, 10);
      holder.close();
      let gone = false;
      for (let i = 0; i < 40 && !gone; i += 1) {
        await new Promise((r) => setTimeout(r, 25));
        gone = await program.queryTree(shown).then(() => false, (e) => /BadWindow/.test(e.message));
      }
      assert.ok(gone);
    } finally {
      program.close();
      holder.close();
    }
  });

  it("reports a property change and a window's end as events", async () => {
    const { connectX11, EVENT_MASK } = await load("x11Wire.mjs");
    const program = await connectX11({ display });
    const holder = await connectX11({ display });
    try {
      const seen = [];
      holder.onEvent((e) => seen.push(e));
      const w = await program.createWindow({ parent: program.root, x: 0, y: 0, width: 50, height: 50 });
      await holder.changeWindowAttributes(w, { eventMask: EVENT_MASK.structure | EVENT_MASK.property });
      const name = await program.internAtom("ASAP_TEST");
      await program.changeProperty(w, name, 6 /* CARDINAL */, [1, 2, 3]);
      assert.deepEqual((await holder.getProperty(w, name)).values, [1, 2, 3]);
      await program.destroyWindow(w);
      await holder.sync();
      for (let i = 0; i < 40 && !seen.some((e) => e.type === "destroy"); i += 1) await new Promise((r) => setTimeout(r, 25));
      assert.ok(seen.some((e) => e.type === "property" && e.window === w && e.atom === name));
      assert.ok(seen.some((e) => e.type === "destroy" && e.window === w));
    } finally {
      program.close();
      holder.close();
    }
  });
});
