"use strict";
// The native boxes say yes only on the owner's click of the first button; the default and the
// Escape answer is Cancel, and a box sits on the main window only while it is alive.
const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const { createConfirms } = require("../desktop-confirms");

function rig({ response = 0, win = null } = {}) {
  const shown = [];
  const dialog = { showMessageBox: async (...args) => { shown.push(args); return { response }; } };
  return { shown, confirms: createConfirms({ dialog, window: () => win }) };
}

const ASKS = {
  confirmAttach: { engine: "postgres", name: "shop", where: "db.example:5432" },
  confirmProvider: { host: "ai.example", loopback: false },
  confirmSystem: { label: "Lab", host: "lab.example" },
  confirmRoutes: { label: "Studio", routes: [{ name: "Office", user: "alice", host: "10.0.0.5", port: 22 }, { name: "VPN", user: "alice", host: "fd12::7", port: 2222 }] },
  confirmKey: { label: "Studio", type: "ssh-ed25519", fingerprint: "SHA256:p2oBR8TPwy74jF66cKIrzSpCBsh7aphbkNZvjdUM6tg", others: 2, routes: ["Office", "VPN"] },
};

describe("desktop confirms", () => {
  for (const [name, ask] of Object.entries(ASKS)) {
    it(`${name} answers yes only for the first button, and Cancel is the default and Escape`, async () => {
      const accepted = rig({ response: 0 });
      assert.equal(await accepted.confirms[name](ask), true);
      const box = accepted.shown[0].at(-1);
      assert.equal(box.defaultId, 1);
      assert.equal(box.cancelId, 1);
      assert.equal(box.buttons[1], "Cancel");
      assert.equal(await rig({ response: 1 }).confirms[name](ask), false);
    });
  }

  it("box 1 of a machine lists every route as name — user@host:port, and its title names no host (MS14)", async () => {
    const { shown, confirms } = rig();
    await confirms.confirmRoutes(ASKS.confirmRoutes);
    const box = shown[0].at(-1);
    assert.equal(box.title, "Add a machine");
    assert.doesNotMatch(box.title + box.message, /10\.0|fd12|alice/);
    assert.match(box.detail, /^Office — alice@10\.0\.0\.5:22$/m);
    assert.match(box.detail, /^VPN — alice@\[fd12::7\]:2222$/m);
  });

  it("box 2 shows the strongest key's fingerprint, its type, the other types, who answered, and how to compare (MS15)", async () => {
    const { shown, confirms } = rig();
    await confirms.confirmKey(ASKS.confirmKey);
    const { title, detail } = shown[0].at(-1);
    assert.equal(title, "Trust a machine's key");
    for (const line of ["SHA256:p2oBR8TPwy74jF66cKIrzSpCBsh7aphbkNZvjdUM6tg", "ssh-ed25519 +2 other key types", "Answered on: Office, VPN",
      "Compare with `ssh-keygen -lf /etc/ssh/ssh_host_ed25519_key.pub` on that machine."]) assert.ok(detail.split("\n").includes(line), line);
    await confirms.confirmKey({ ...ASKS.confirmKey, type: "ecdsa-sha2-nistp256", others: 0 });
    assert.match(shown[1].at(-1).detail, /^ecdsa-sha2-nistp256$/m);
    assert.match(shown[1].at(-1).detail, /ssh_host_ecdsa_key\.pub/);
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
