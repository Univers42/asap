"use strict";
// The terminal view's right-click (terminalMenu.mjs): main pops it only for the shown view's own top
// frame, makes its popup once, and hands the page's fields over untouched for the popup to check.
const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const { contents, event, setup } = require("./support/terminal-view-fakes");

const RECT = { x: 0, y: 500, width: 1280, height: 300 };
const FIELDS = { items: [{ id: "workbench.action.terminal.paste", disabled: false }], held: null };
const shown = () => {
  const s = setup();
  s.terminal.placeFromApp(event(s.app), RECT);
  return s;
};
function popups() {
  const asked = [];
  let made = 0;
  const make = async () => { made += 1; return async (fields) => { asked.push(fields); return { ok: true, chosen: null }; }; };
  return { asked, make, made: () => made };
}

describe("the terminal view's menu", () => {
  it("pops for the shown view's top frame, making the popup once", async () => {
    const s = shown();
    const p = popups();
    assert.deepEqual(await s.terminal.popMenu(event(s.view().webContents), FIELDS, p.make), { ok: true, chosen: null });
    await s.terminal.popMenu(event(s.view().webContents), FIELDS, p.make);
    assert.deepEqual(p.asked, [FIELDS, FIELDS]);
    assert.equal(p.made(), 1);
  });

  it("is Unsupported for the app's page, a sub-frame, another view, a hidden view, or before any view", async () => {
    const none = setup();
    const p = popups();
    assert.deepEqual(await none.terminal.popMenu(event(contents(8, "app://terminal/index.html")), FIELDS, p.make), { error: "Unsupported" });
    const s = shown();
    const wc = s.view().webContents;
    for (const e of [event(s.app), event(wc, { url: "app://terminal/index.html" }), event(contents(8, "app://terminal/index.html")), null]) {
      assert.deepEqual(await s.terminal.popMenu(e, FIELDS, p.make), { error: "Unsupported" });
    }
    s.terminal.placeFromApp(event(s.app), null);
    assert.deepEqual(await s.terminal.popMenu(event(wc), FIELDS, p.make), { error: "Unsupported" });
    assert.equal(p.made(), 0, "no popup is even made for a refused sender");
  });
});
