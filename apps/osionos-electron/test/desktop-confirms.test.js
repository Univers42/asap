"use strict";
// The native boxes say yes only on the owner's click of the second button; Cancel comes first and
// is the default and the Escape answer (MS47), and a box sits on the main window only while it is alive.
const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const { createConfirms } = require("../desktop-confirms");
const files = require("../desktop-files-host");

function rig({ response = 1, win = null } = {}) {
  const shown = [];
  const dialog = { showMessageBox: async (...args) => { shown.push(args); return { response }; } };
  return { shown, confirms: createConfirms({ dialog, window: () => win }) };
}

const ASKS = {
  confirmAttach: { engine: "postgres", name: "shop", where: "db.example:5432" },
  confirmProvider: { host: "ai.example", loopback: false },
  confirmSystem: { label: "Lab", host: "lab.example" },
  confirmRoutes: { label: "Studio", routes: [{ name: "Office", user: "alice", host: "10.0.0.5", port: 22 }, { name: "VPN", user: "alice", host: "fd12::7", port: 2222 }] },
  confirmKey: { label: "Studio", type: "ssh-ed25519", fingerprint: "SHA256:p2oBR8TPwy74jF66cKIrzSpCBsh7aphbkNZvjdUM6tg", routes: ["Office", "VPN"] },
};

describe("desktop confirms", () => {
  for (const [name, ask] of Object.entries(ASKS)) {
    it(`${name} answers yes only for the second button, and Cancel is first, the default and Escape (MS47)`, async () => {
      const accepted = rig({ response: 1 });
      assert.equal(await accepted.confirms[name](ask), true);
      const box = accepted.shown[0].at(-1);
      assert.deepEqual([box.buttons.length, box.buttons[0], box.defaultId, box.cancelId, box.noLink], [2, "Cancel", 0, 0, true]);
      assert.equal(await rig({ response: 0 }).confirms[name](ask), false);
    });
  }

  it("a machine box and a files-frame box are drawn with the same button order and answers (MS47)", async () => {
    const shape = ({ buttons, defaultId, cancelId, noLink, type }) => ({ refusal: buttons[0], count: buttons.length, defaultId, cancelId, noLink, type });
    const machine = rig();
    await machine.confirms.confirmRoutes(ASKS.confirmRoutes);
    const shown = [];
    const dialog = { showMessageBox: async (_win, box) => { shown.push(box); return { response: 1 }; } };
    assert.equal(await files.askOver(dialog, {}, files.showBox({ label: "~/notes", machine: "Studio" })), true);
    assert.deepEqual(shape(shown[0]), shape(machine.shown[0].at(-1)));
  });

  it("box 1 of a machine lists every route as name — user@host:port, and its title names no host (MS14)", async () => {
    const { shown, confirms } = rig();
    await confirms.confirmRoutes(ASKS.confirmRoutes);
    const box = shown[0].at(-1);
    assert.equal(box.title, "Add a machine");
    assert.doesNotMatch(box.title + box.message, /10\.0|fd12|alice/);
    assert.match(box.detail, /^Office — alice@10\.0\.0\.5:22$/m);
    assert.match(box.detail, /^VPN — alice@\[fd12::7\]:2222$/m);
  });

  it("box 2 is the pinned key's fingerprint and type, who answered, and how to compare, and nothing else (MS45)", async () => {
    const { shown, confirms } = rig();
    await confirms.confirmKey({ ...ASKS.confirmKey, others: 2 });
    const { title, detail } = shown[0].at(-1);
    assert.equal(title, "Trust a machine's key");
    assert.deepEqual(detail.split("\n"), ["SHA256:p2oBR8TPwy74jF66cKIrzSpCBsh7aphbkNZvjdUM6tg", "ssh-ed25519", "Answered on: Office, VPN",
      "Compare with `ssh-keygen -lf /etc/ssh/ssh_host_ed25519_key.pub` on that machine."]);
    await confirms.confirmKey({ ...ASKS.confirmKey, type: "ecdsa-sha2-nistp256" });
    assert.deepEqual(shown[1].at(-1).detail.split("\n").slice(1, 2), ["ecdsa-sha2-nistp256"]);
    assert.match(shown[1].at(-1).detail, /ssh_host_ecdsa_key\.pub/);
  });

  it("PP16 the programs box says Keep off first, and names X11, the tab, the typing and the hand-back", async () => {
    const win = { isDestroyed: () => false };
    const accepted = rig({ response: 1, win });
    assert.equal(await accepted.confirms.confirmProgramPanes(), true);
    const [parent, box] = accepted.shown[0];
    assert.equal(parent, win);
    assert.deepEqual([box.buttons, box.defaultId, box.cancelId, box.noLink], [["Keep off", "Turn on"], 0, 0, true]);
    for (const said of [/X11/, /inside an ASAP tab/, /what you type goes to that program/, /hands every program back to the desktop/]) {
      assert.match(box.detail, said);
    }
    assert.equal(await rig({ response: 0 }).confirms.confirmProgramPanes(), false);
  });

  it("S10 MD1/MD21 the macOS box refuses first, names the grant's home, and the re-grant steps when untrusted", async () => {
    const off = rig({ response: 1 });
    assert.equal(await off.confirms.confirmMacDock({ on: false, trusted: false }), true);
    const box = off.shown[0].at(-1);
    assert.deepEqual([box.buttons, box.defaultId, box.cancelId], [["Keep off", "Turn on"], 0, 0]);
    for (const said of [/what you type goes to that program/, /asks once/, /puts every program back/, /stays until you remove it in System Settings/]) assert.match(box.detail, said);
    const untrusted = rig({ response: 0 });
    assert.equal(await untrusted.confirms.confirmMacDock({ on: true, trusted: false }), false);
    const onBox = untrusted.shown[0].at(-1);
    assert.deepEqual(onBox.buttons, ["Turn off", "Keep on"]);
    assert.match(onBox.detail, /remove ASAP with the minus button, then add it back/);
    assert.doesNotMatch(onBox.detail, /asks once/);
    const trusted = rig({ response: 1 });
    await trusted.confirms.confirmMacDock({ on: true, trusted: true });
    assert.doesNotMatch(trusted.shown[0].at(-1).detail, /no longer lets/);
  });

  it("S10 MD25 docking off says so in one OK box: programs not closed, Cmd-Tab or the Dock brings them back", async () => {
    const told = rig({ response: 0 });
    await told.confirms.tellMacDockOff();
    const box = told.shown[0].at(-1);
    assert.deepEqual([box.type, box.buttons, box.defaultId, box.cancelId], ["info", ["OK"], 0, 0]);
    for (const said of [/until you restart ASAP/, /not closed/, /Cmd-Tab/, /Dock/]) assert.match(`${box.message}\n${box.detail}`, said);
  });

  it("a box sits on the main window while it lives, and on nothing once it is destroyed", async () => {
    const win = { destroyed: false, isDestroyed() { return this.destroyed; } };
    const live = rig({ win });
    await live.confirms.confirmSystem(ASKS.confirmSystem);
    assert.equal(live.shown[0][0], win);
    win.destroyed = true;
    await live.confirms.confirmSystem(ASKS.confirmSystem);
    assert.equal(live.shown[1].length, 1);
  });
});
