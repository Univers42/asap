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
