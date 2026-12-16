// Main draws the files frame's row menu (hostMenu.mjs): the frame names ids only, main owns every
// label, group and reason, and a popup answers the chosen id or null once, or Unsupported when it cannot pop.
const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const { pathToFileURL } = require("node:url");

const load = () => import(pathToFileURL(path.join(__dirname, "..", "native", "hostMenu.mjs")).href);
const item = (id, disabled = false) => ({ id, disabled });

test("readMenuFields keeps known ids in order and refuses every other shape", async () => {
  const { readMenuFields } = await load();
  const good = { items: [item("open"), item("rename", true)], held: "readOnly" };
  assert.deepEqual(readMenuFields(good), good);
  assert.deepEqual(readMenuFields({ items: [item("copy")], held: null }), { items: [item("copy")], held: null });
  const bad = [
    null, [], { items: [] , held: null }, { items: [item("open")] }, { items: [item("open")], held: null, x: 1 },
    { items: [item("format")], held: null }, { items: [item("open"), item("open")], held: null },
    { items: [{ id: "open" }], held: null }, { items: [{ id: "open", disabled: "no" }], held: null },
    { items: [{ id: "open", disabled: false, label: "Evil" }], held: null }, { items: [item("open")], held: "Click me" },
    { items: [item("toString")], held: null }, { items: [item("open")], held: "constructor" },
    { items: Array.from({ length: 40 }, () => item("open")), held: null },
  ];
  for (const fields of bad) assert.equal(readMenuFields(fields), null, JSON.stringify(fields));
});

test("menuTemplate takes labels from main's table, parts groups, and ends with the held reason", async () => {
  const { menuTemplate, MENU_HELD } = await load();
  const chosen = [];
  const template = menuTemplate({ items: [item("open"), item("reveal"), item("rename", true)], held: "readOnly" }, "linux", (id) => chosen.push(id));
  assert.deepEqual(template.map((row) => row.type === "separator" ? "--" : [row.label, row.enabled]), [
    ["Open", true], "--", ["Open Containing Folder", true], "--", ["Rename", false], "--", [MENU_HELD.readOnly, false],
  ]);
  template[0].click();
  assert.deepEqual(chosen, ["open"]);
  assert.equal(menuTemplate({ items: [item("reveal")], held: null }, "darwin", () => {})[0].label, "Reveal in Finder");
  assert.equal(menuTemplate({ items: [item("reveal")], held: null }, "win32", () => {})[0].label, "Reveal in File Explorer");
  const noneHeld = menuTemplate({ items: [item("open")], held: "readOnly" }, "linux", () => {});
  assert.equal(noneHeld.length, 1, "a reason with nothing disabled is not shown");
});

function fakeMenu() {
  const popped = [];
  const Menu = {
    buildFromTemplate(template) {
      const menu = { template, closed: 0, armed: [], once(event) { menu.armed.push(event); }, popup(options) { popped.push({ menu, armed: [...menu.armed], options }); }, closePopup() { menu.closed += 1; } };
      return menu;
    },
  };
  return { Menu, popped };
}

test("a popup answers the clicked id once, null on a close, and a second one closes the first", async () => {
  const { createMenuPopup } = await load();
  const { Menu, popped } = fakeMenu();
  const win = { isFocused: () => true, isDestroyed: () => false };
  const pop = createMenuPopup({ Menu, window: () => win, platform: "linux", closeDelayMs: 0 });
  const first = pop({ items: [item("open")], held: null });
  assert.equal(popped[0].options.window, win);
  popped[0].menu.template[0].click();
  popped[0].options.callback();
  assert.deepEqual(await first, { ok: true, chosen: "open" });

  const closed = pop({ items: [item("open")], held: null });
  popped[1].options.callback();
  assert.deepEqual(await closed, { ok: true, chosen: null });

  const replaced = pop({ items: [item("open")], held: null });
  const second = pop({ items: [item("copy")], held: null });
  assert.deepEqual(await replaced, { ok: true, chosen: null });
  assert.equal(popped[2].menu.closed, 1);
  popped[3].menu.template[0].click();
  assert.deepEqual(await second, { ok: true, chosen: "copy" });
});

test("the row menu arms the closing-press replay before it pops (asap #241)", async () => {
  const { createMenuPopup } = await load();
  const { Menu, popped } = fakeMenu();
  const pop = createMenuPopup({ Menu, window: () => ({ isFocused: () => true, isDestroyed: () => false }), platform: "linux", closeDelayMs: 0 });
  void pop({ items: [item("open")], held: null });
  assert.deepEqual(popped[0].armed, ["menu-will-show", "menu-will-close"]);
});

test("a disabled item never answers, and nothing pops over an unfocused or missing window", async () => {
  const { createMenuPopup, menuTemplate } = await load();
  assert.equal(menuTemplate({ items: [item("delete", true)], held: null }, "linux", () => assert.fail("ran")).at(0).click, undefined);
  const { Menu, popped } = fakeMenu();
  const blurred = createMenuPopup({ Menu, window: () => ({ isFocused: () => false, isDestroyed: () => false }), platform: "linux" });
  assert.deepEqual(await blurred({ items: [item("open")], held: null }), { error: "Unsupported" });
  assert.deepEqual(await createMenuPopup({ Menu, window: () => null, platform: "linux" })({ items: [item("open")], held: null }), { error: "Unsupported" });
  assert.equal(popped.length, 0);
});

test("ASAP_FRAME_MENUS=1 hands every menu back to the frame, a focused window included", async () => {
  const { createMenuPopup } = await load();
  const { Menu, popped } = fakeMenu();
  const win = { isFocused: () => true, isDestroyed: () => false };
  const pop = createMenuPopup({ Menu, window: () => win, platform: "linux", env: { ASAP_FRAME_MENUS: "1" } });
  assert.deepEqual(await pop({ items: [item("open")], held: null }), { error: "Unsupported" });
  assert.equal(popped.length, 0);
});

// Caveat: reads the frame's ROWS by regex, one `{ id: "…", group: N, label: () => "…"` per line; a row
// whose label is computed (reveal) is skipped, and a row wrapped across lines is missed (under-reports).
test("main labels and groups every row the frame's table offers, as the frame does", async (t) => {
  const source = path.join(__dirname, "..", "..", "osionos", "app", "src", "editor-client", "desktopMenu.ts");
  const fs = require("node:fs");
  if (!fs.existsSync(source)) return t.skip("osionos checkout absent");
  const rows = [...fs.readFileSync(source, "utf8").matchAll(/\{ id: "(\w+)", group: (\d), label: \(\) => "([^"]+)"/g)];
  assert.ok(rows.length > 10, "the frame's table was read");
  const { menuTemplate } = await load();
  const labels = menuTemplate({ items: rows.map(([, id]) => item(id)), held: null }, "linux", () => {})
    .map((row) => row.label ?? "--");
  const expected = rows.flatMap(([, , group, label], index) => (index > 0 && rows[index - 1][2] !== group ? ["--", label] : [label]));
  assert.deepEqual(labels, expected);
});
