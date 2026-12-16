// Monaco's language actions in a file's own right-click menu (asap #237), in the packaged files
// edition with TS on: a TS file offers Go to Definition, Go to References, Peek, Rename Symbol and
// Format Document, and F2 on a symbol opens the rename box; a JSON file, whose language formats but
// has no symbol service, offers Format Document and none of the symbol items. Nothing is renamed:
// the box is closed with Escape, so the tab stays clean for the steps after this one.
// Caveat: items are matched by their English labels; a Monaco that renames a label reads FAIL here
// (the detail lists every label it saw), never a false PASS.
import { until } from "./machines-page.mjs";
import { openFile } from "./files-problems-probe.mjs";
import { BROKEN_JSON, TS_FILES } from "./files-problems-fixture.mjs";

const SHOWN_PANE = `[...document.querySelectorAll('iframe[title^="File on "]')].find((el) => el.checkVisibility() && el.getBoundingClientRect().width > 0)`;
const SYMBOL_ITEMS = ["Go to Definition", "Go to References", "Peek", "Rename Symbol"];
const FORMAT_ITEM = "Format Document";

// Monaco draws its context menu in a shadow root (useShadowDOM), so every open shadow root is read.
const MENU_LABELS = `(() => {
  const roots = [document, ...[...document.querySelectorAll("*")].map((el) => el.shadowRoot).filter(Boolean)];
  return roots.flatMap((root) => [...root.querySelectorAll(".monaco-menu .action-label")])
    .map((el) => (el.getAttribute("aria-label") || el.textContent).replace(/&&/g, "").trim()).filter(Boolean);
})()`;
const RENAME_BOX = `Boolean(document.querySelector(".rename-box input"))`;

// The middle of the first drawn occurrence of `word`: Monaco merges neighbouring tokens into one
// span, so the word's own box comes from a Range on the span's text, not from the span.
const wordPoint = (word) => `(() => {
  for (const span of document.querySelectorAll(".view-lines .view-line span span")) {
    const text = span.firstChild;
    const at = text ? text.textContent.indexOf(${JSON.stringify(word)}) : -1;
    if (at < 0) continue;
    const range = document.createRange();
    range.setStart(text, at);
    range.setEnd(text, at + ${word.length});
    const r = range.getBoundingClientRect();
    if (r.width) return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
  }
  return null;
})()`;

async function pressWord(ctx, pane, word, buttonName) {
  const spot = await until(() => ctx.fr.pointIn(pane, SHOWN_PANE, wordPoint(word)), Boolean, 8000);
  if (spot) await ctx.p.clickAt(spot.x, spot.y, 1, buttonName);
  return Boolean(spot);
}

async function menuAt(ctx, pane, word) {
  const pressed = await pressWord(ctx, pane, word, "right");
  const labels = pressed ? await until(() => ctx.fr.evaluate(pane, MENU_LABELS), (seen) => seen?.length > 0, 5000) : null;
  await ctx.p.key("Escape");
  return { pressed, labels: labels ?? [] };
}

export async function stepsLanguageMenu(ctx) {
  const { p, fr, say } = ctx;
  const ts = await openFile(ctx, TS_FILES[0]);
  const tsMenu = ts.pane ? await menuAt(ctx, ts.pane, "Item1") : { pressed: false, labels: [] };
  const missing = [...SYMBOL_ITEMS, FORMAT_ITEM].filter((item) => !tsMenu.labels.includes(item));
  say("editor-ts-menu-offers-language-actions", missing.length === 0, `missing ${JSON.stringify(missing)}; pressed ${tsMenu.pressed}, labels ${JSON.stringify(tsMenu.labels)}`);

  const placed = ts.pane && await pressWord(ctx, ts.pane, "Item1", "left");
  if (placed) await p.key("F2");
  const box = placed && await until(() => fr.evaluate(ts.pane, RENAME_BOX), Boolean, 10_000);
  await p.key("Escape");
  const closed = box && await until(() => fr.evaluate(ts.pane, `!${RENAME_BOX}`), Boolean, 3000);
  say("editor-ts-f2-opens-the-rename-box", Boolean(box && closed), `cursor placed ${Boolean(placed)}, rename box ${Boolean(box)}, closed by Escape ${Boolean(closed)}`);

  const json = await openFile(ctx, BROKEN_JSON);
  const jsonMenu = json.pane ? await menuAt(ctx, json.pane, "name") : { pressed: false, labels: [] };
  const offered = SYMBOL_ITEMS.filter((item) => jsonMenu.labels.includes(item));
  const formats = jsonMenu.labels.includes(FORMAT_ITEM);
  say("editor-json-menu-has-no-symbol-actions", jsonMenu.labels.length > 0 && offered.length === 0 && formats, `symbol items shown ${JSON.stringify(offered)}, ${FORMAT_ITEM} ${formats}; labels ${JSON.stringify(jsonMenu.labels)}`);
}
