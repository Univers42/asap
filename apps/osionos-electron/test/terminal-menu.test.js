"use strict";
// Main draws the terminal view's right-click menu (terminalMenu.mjs): VS Code's own menu is a DOM menu
// cut at the view's edge. The page names VS Code command ids only; every label and key is main's.
const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const { pathToFileURL } = require("node:url");

const load = () => import(pathToFileURL(path.join(__dirname, "..", "native", "terminalMenu.mjs")).href);
const T = "workbench.action.terminal.";
const item = (id, disabled = false) => ({ id: T + id, disabled });

test("readTerminalMenu keeps known command ids and refuses anything else", async () => {
  const { readTerminalMenu } = await load();
  const good = { items: [item("new"), item("copySelection", true), item("paste")], held: null };
  assert.deepEqual(readTerminalMenu(good), good);
  for (const bad of [
    null, { items: [item("new")], held: "readOnly" }, { items: [{ id: "workbench.action.files.delete", disabled: false }], held: null },
    { items: [item("new"), item("new")], held: null }, { items: [{ ...item("new"), label: "Evil" }], held: null }, { items: [], held: null },
  ]) assert.equal(readTerminalMenu(bad), null, JSON.stringify(bad));
});

test("the template shows main's labels, groups and keys, New Terminal on Ctrl+Shift+`", async () => {
  const { terminalTemplate } = await load();
  const chosen = [];
  const rows = terminalTemplate({ items: [item("new"), item("split"), item("copySelection"), item("paste"), item("clear")], held: null }, "linux", (id) => chosen.push(id));
  assert.deepEqual(rows.map((row) => row.type === "separator" ? "--" : [row.label, row.accelerator ?? ""]), [
    ["New Terminal", "Ctrl+Shift+`"], ["Split Terminal", "Ctrl+Shift+5"], "--", ["Copy", "Ctrl+Shift+C"], ["Paste", "Ctrl+Shift+V"], "--", ["Clear", ""],
  ]);
  assert.ok(rows.filter((row) => row.accelerator).every((row) => row.registerAccelerator === false), "a key is shown, never bound by the menu");
  rows[0].click();
  assert.deepEqual(chosen, [T + "new"]);
  assert.equal(terminalTemplate({ items: [item("copySelection")], held: null }, "darwin", () => {})[0].accelerator, "Cmd+C");
});

test("createTerminalMenu answers Invalid for a bad wire and pops a valid one over the window", async () => {
  const { createTerminalMenu } = await load();
  const popped = [];
  const Menu = { buildFromTemplate: (template) => { const armed = []; return { template, once: (event) => armed.push(event), popup(options) { popped.push({ template, armed: [...armed], options }); }, closePopup() {} }; } };
  const pop = createTerminalMenu({ Menu, window: () => ({ isFocused: () => true, isDestroyed: () => false }), platform: "linux", closeDelayMs: 0 });
  assert.deepEqual(await pop({ items: [{ id: "x", disabled: false }], held: null }), { error: "Invalid" });
  assert.equal(popped.length, 0);
  const answer = pop({ items: [item("selectAll")], held: null });
  assert.deepEqual(popped[0].armed, ["menu-will-show", "menu-will-close"], "the closing-press replay is armed (asap #241)");
  popped[0].template[0].click();
  assert.deepEqual(await answer, { ok: true, chosen: T + "selectAll" });
});
