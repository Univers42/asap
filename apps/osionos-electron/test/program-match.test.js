"use strict";

// LP7, LP8, LP10, LP11 (devil ruling S9 re-rule): the first windows a launch's recorded process may
// have held beyond PP4's normal top-level of the entry's class, and the ones that stay outside.
const { describe, it, beforeEach, afterEach } = require("node:test");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const assert = require("node:assert/strict");
const { XVFB, programRig } = require("./program-rig");

describe("program window match", XVFB, () => {
  const rig = programRig(260);
  let panes;
  // Every window here is drawn before the launch answers, so a short find only shortens refusals.
  beforeEach(() => { panes = rig.createPanes({ findMs: 600 }); });

  const parent = async (w) => (await rig.main.queryTree(w)).parent;

  async function open(id, make) {
    let made;
    rig.launching(async () => { made = await make(); });
    return { result: await panes.open("t1", id), made };
  }

  async function expectHeld(id, make) {
    const { result, made } = await open(id, make);
    assert.deepEqual(result, { ok: true });
    assert.deepEqual(await rig.containers(), [await parent(made.w)]);
    return made;
  }

  async function expectOutside(id, make, reason = "opened_outside") {
    const { result, made } = await open(id, make);
    assert.deepEqual(result, { ok: false, reason });
    assert.equal(await parent(made.w), rig.main.root);
    assert.deepEqual(await rig.containers(), []);
  }

  // A toolkit's group leader: never mapped, never listed, drawn by the same process (U4).
  const leader = (options = {}) => rig.program({ map: false, list: false, ...options });

  describe("LP11 class under the record", () => {
    it("holds the launched process's window when the entry names no class", async () => {
      await expectHeld("unknown", () => rig.program({ cls: "display" }));
    });

    it("holds it when a class guessed from Exec differs from WM_CLASS", async () => {
      await expectHeld("guessed", () => rig.program({ cls: "kate" }));
    });

    it("still refuses it when the entry declared another class", async () => {
      await expectOutside("app", () => rig.program({ cls: "gimp" }));
    });
  });

  describe("LP7 / LP8 terminal entries", () => {
    it("holds the launched terminal's window whatever class the terminal gives it", async () => {
      await expectHeld("terminal", () => rig.program({ cls: "konsole" }));
    });

    it("refuses the launched process's window when it names no class", async () => {
      await expectOutside("terminal", () => rig.program({ cls: null }));
    });

    // LP7 replaces the class only; PP4's normal top-level stays, so LP10 is not a terminal's way in.
    it("refuses the launched terminal's dialog-shaped first window", async () => {
      await expectOutside("terminal", async () => rig.program({ cls: "konsole", type: ["DIALOG"], transient: (await leader()).w }));
    });

    // T-LP8: the launched konsole handed the command to one already running and ended. The page's
    // "close it and open it again" cannot work while that konsole runs, so this is a hand-off.
    it("T-LP8 never holds a decoy terminal's window, and says it started through another program", async () => {
      rig.life.running = false;
      await expectOutside("terminal", () => rig.program({ pid: [5151], cls: "konsole" }), "handoff");
    });

    it("an app whose launch ended while another window of its class opened still says it opened outside", async () => {
      rig.life.running = false;
      await expectOutside("app", () => rig.program({ pid: [5151], cls: "kate" }));
    });

    it("T-LP8 holds the launched terminal's window beside a decoy's", async () => {
      let decoy;
      const made = await expectHeld("terminal", async () => {
        decoy = await rig.program({ pid: [5151], cls: "konsole" });
        return rig.program({ cls: "konsole" });
      });
      assert.equal(await parent(decoy.w), rig.main.root);
      assert.notEqual(await parent(made.w), rig.main.root);
    });
  });

  describe("LP10 a dialog-shaped first window", () => {
    it("T-LP10a holds a group transient whose unshown leader is the record's", async () => {
      await expectHeld("app", async () => rig.program({ type: ["DIALOG"], transient: (await leader()).w }));
    });

    it("holds a group transient that names the root", async () => {
      await expectHeld("app", () => rig.program({ transient: rig.main.root }));
    });

    it("holds a dialog-typed window that is transient for no window", async () => {
      await expectHeld("app", () => rig.program({ type: ["DIALOG", "NORMAL"] }));
    });

    it("T-LP10b refuses a transient of a window the record already shows", async () => {
      const managed = await rig.program();
      await expectOutside("app", () => rig.program({ type: ["DIALOG"], transient: managed.w }));
    });

    // A minimized window is listed yet not viewable: the list, not the map state, says it is shown.
    it("T-LP10b refuses a transient of a listed window of the record that is not mapped", async () => {
      const minimized = await rig.program({ map: false });
      await expectOutside("app", () => rig.program({ type: ["DIALOG"], transient: minimized.w }));
    });

    it("T-LP10b refuses a transient of a viewable window the window manager does not list", async () => {
      await expectOutside("app", async () => rig.program({ type: ["DIALOG"], transient: (await leader({ map: true })).w }));
    });

    it("T-LP10c refuses a group transient whose leader another process drew", async () => {
      await expectOutside("app", async () => rig.program({ type: ["DIALOG"], transient: (await leader({ pid: [5151] })).w }));
    });

    it("refuses a utility or splash window, and a dialog beside another new window of the process", async () => {
      await expectOutside("app", async () => rig.program({ type: ["UTILITY"], transient: (await leader()).w }));
      await expectOutside("app", () => rig.program({ type: ["SPLASH"] }));
      await expectOutside("app", async () => {
        await rig.program({ type: ["UTILITY"] });
        return rig.program({ type: ["DIALOG"] });
      });
    });

    // QC3 is unchanged: a transient is never asked to close.
    it("releases a held dialog on close instead of asking it", async () => {
      const made = await expectHeld("app", async () => rig.program({ type: ["DIALOG"], transient: (await leader()).w }));
      assert.deepEqual(await panes.close("t1"), { released: true });
      assert.equal(await parent(made.w), rig.main.root);
    });
  });

  // The no-pid lift (S9 "What lifts the BLOCKs"): a window that writes no _NET_WM_PID is the
  // record's only on the X server's word. `xres` stands in for that word, window by window.
  describe("LP3 / LP10 with XRes as the owner source", () => {
    const xres = new Map();
    beforeEach(() => { xres.clear(); rig.owner.clientPid = async (x11, w) => xres.get(w) ?? null; });
    afterEach(() => { rig.owner.clientPid = async () => null; });

    async function drawn(client, options = {}) {
      const made = await rig.program({ pid: null, ...options });
      if (client !== null) xres.set(made.w, client);
      return made;
    }

    // U3/U4: ImageMagick's `display` writes no _NET_WM_PID and no window type.
    it("holds a window that names no process when the X server names the launched one", async () => {
      await expectHeld("unknown", () => drawn(4242, { cls: "display" }));
    });

    it("holds it under a class that differs from the one guessed from Exec", async () => {
      await expectHeld("guessed", () => drawn(4242, { cls: "display" }));
    });

    it("refuses a window that names no process when the X server names another one, or none", async () => {
      await expectOutside("app", () => drawn(5151));
      await expectOutside("app", () => drawn(null));
    });

    it("T-LP10a holds a group transient whose unshown leader the X server gives the record", async () => {
      await expectHeld("app", async () => drawn(4242, { type: ["DIALOG"], transient: (await drawn(4242, { map: false, list: false })).w }));
    });

    it("T-LP10b refuses a transient of a window the record already shows", async () => {
      const managed = await drawn(4242);
      await expectOutside("app", () => drawn(4242, { type: ["DIALOG"], transient: managed.w }));
    });

    it("T-LP10c refuses a group transient whose leader the X server gives another process", async () => {
      await expectOutside("app", async () => drawn(4242, { type: ["DIALOG"], transient: (await drawn(5151, { map: false, list: false })).w }));
    });

    // "The only fresh window of that pid" counts the X server's pid when the window names none.
    it("refuses a dialog beside a shown window the X server gives the same process", async () => {
      await expectOutside("app", async () => {
        await drawn(4242, { machine: null, cls: "other" });
        return drawn(4242, { type: ["DIALOG"] });
      });
    });

    // The rig's windows are this process's, so the real server names process.pid for each.
    it("T-LP10a holds on the real X server's answer", async () => {
      const { windowClientPid } = await import(pathToFileURL(path.join(__dirname, "..", "native", "x11Res.mjs")).href);
      const pid = rig.record.pid;
      rig.owner.clientPid = windowClientPid;
      rig.record.pid = process.pid;
      try {
        await expectHeld("app", async () => rig.program({ pid: null, type: ["DIALOG"], transient: (await leader({ pid: null })).w }));
      } finally {
        rig.record.pid = pid;
      }
    });
  });

  // A failed read of the entry must not lose a declared class: nothing is launched.
  it("does not launch when the entry's match cannot be read", async () => {
    let launched = false;
    const failing = rig.createPanes({ windowMatch: async () => { throw new Error("unreadable"); } });
    rig.launching(async () => { launched = true; });
    assert.deepEqual(await failing.open("t1", "app"), { ok: false, reason: "launch_failed" });
    assert.equal(launched, false);
  });
});
