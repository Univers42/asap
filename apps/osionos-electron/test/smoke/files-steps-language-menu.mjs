// Monaco's language actions in a file's own right-click menu (asap #237), in the packaged files
// edition with TS on: a TS file offers Go to Definition, Go to References, Peek, Rename Symbol and
// Format Document, and F2 on a symbol opens the rename box; a JSON file, whose language formats but
// has no symbol service, offers Format Document and none of the symbol items. Nothing is renamed:
// the box is closed with Escape, so the tab stays clean for the steps after this one.
// Caveat: items are matched by their English labels; a Monaco that renames a label reads FAIL here
// (the detail lists every label it saw), never a false PASS.
import { until } from "./machines-page.mjs";
import { activeTab, openFile } from "./files-problems-probe.mjs";
import { BROKEN_JSON, TS_FILES } from "./files-problems-fixture.mjs";

// File panes; the one in front is the only one visible (a tab kept behind is hidden by visibility,
// which checkVisibility() alone passes).
const PANES = `iframe[title^="File on "]`;
const SHOWN = `[...document.querySelectorAll('${PANES}')].map((el) => el.checkVisibility({ opacityProperty: true, visibilityProperty: true }) && el.getBoundingClientRect().width > 0)`;
const paneAt = (index) => `document.querySelectorAll('${PANES}')[${index}]`;
const SYMBOL_ITEMS = ["Go to Definition", "Go to References", "Peek", "Rename Symbol"];
const FORMAT_ITEM = "Format Document";

// Monaco draws its context menu in a shadow root (useShadowDOM), so every open shadow root is read.
const MENU_LABELS = `(() => {
  const roots = [document, ...[...document.querySelectorAll("*")].map((el) => el.shadowRoot).filter(Boolean)];
  return roots.flatMap((root) => [...root.querySelectorAll(".monaco-menu .action-label")])
    .map((el) => (el.getAttribute("aria-label") || el.textContent).replace(/&&/g, "").trim()).filter(Boolean);
})()`;
// Monaco hides the rename widget on Escape and keeps it in the DOM, so only a visible one counts.
const RENAME_BOX = `[...document.querySelectorAll(".rename-box input")].some((el) => el.checkVisibility({ opacityProperty: true, visibilityProperty: true }))`;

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

// The visible pane that draws `name`, matched to its DevTools target by frame id (an out-of-process
// frame's target id is its frame id). Two panes can be visible side by side; a copy of the tab kept
// behind is not visible, though openFile's probe matches it too.
async function shownPane(ctx, name) {
  const { p, fr } = ctx;
  const shown = await p.evaluate(SHOWN);
  const count = shown?.filter(Boolean).length ?? 0;
  const { root } = (await p.send("DOM.getDocument")).result;
  const { nodeIds } = (await p.send("DOM.querySelectorAll", { nodeId: root.nodeId, selector: PANES })).result;
  const live = await fr.live();
  const drawsIt = `Boolean(document.querySelector(".monaco-editor") && document.querySelector(${JSON.stringify(`span[title="${name}"]`)}))`;
  for (const [index, visible] of (shown ?? []).entries()) {
    if (!visible) continue;
    const { node } = (await p.send("DOM.describeNode", { nodeId: nodeIds[index] })).result;
    const frame = live.find((candidate) => candidate.id === node.frameId);
    if (frame && await fr.evaluate(frame, drawsIt).catch(() => false)) return { index, pane: frame, why: `${count} visible panes, ${name} in pane ${index}` };
  }
  return { why: `${count} visible panes, none draws ${name}` };
}

// `name`'s tab in front, then a press on `word` in the frame it draws in, which must take the focus.
async function caretOn(ctx, name, word) {
  const { p, fr } = ctx;
  const opened = await openFile(ctx, name);
  const front = opened.pane && await until(() => p.evaluate(activeTab), (tabs) => tabs?.includes(name), 8000);
  const lastTry = () => shownPane(ctx, name).catch((error) => ({ why: `pane lookup threw ${error?.message}` }));
  const { index, pane, why } = front ? (await until(() => shownPane(ctx, name), (found) => found?.pane, 5000)) ?? (await lastTry()) : { why: "tab not in front" };
  const spot = pane && await until(() => fr.pointIn(pane, paneAt(index), wordPoint(word)), Boolean, 8000);
  if (spot) await p.clickAt(spot.x, spot.y);
  const focused = spot && await until(() => fr.evaluate(pane, "document.hasFocus()"), Boolean, 3000);
  return { pane, spot, focused: Boolean(focused), seen: `front ${Boolean(front)}, ${why}, word ${spot ? "pressed" : "not found"}, focused ${Boolean(focused)}` };
}

async function menuAt(ctx, name, word) {
  const at = await caretOn(ctx, name, word);
  if (at.focused) await ctx.p.clickAt(at.spot.x, at.spot.y, 1, "right");
  const labels = at.focused ? await until(() => ctx.fr.evaluate(at.pane, MENU_LABELS), (seen) => seen?.length > 0, 5000) : null;
  await ctx.p.key("Escape");
  return { ...at, labels: labels ?? [] };
}

export async function stepsLanguageMenu(ctx) {
  const { p, fr, say } = ctx;
  const ts = await menuAt(ctx, TS_FILES[0], "Item1");
  const missing = [...SYMBOL_ITEMS, FORMAT_ITEM].filter((item) => !ts.labels.includes(item));
  say("editor-ts-menu-offers-language-actions", missing.length === 0, `missing ${JSON.stringify(missing)}; ${ts.seen}, labels ${JSON.stringify(ts.labels)}`);

  const caret = await caretOn(ctx, TS_FILES[0], "Item1");
  if (caret.focused) await p.key("F2");
  const box = caret.focused && await until(() => fr.evaluate(caret.pane, RENAME_BOX), Boolean, 10_000);
  await p.key("Escape");
  const closed = box && await until(() => fr.evaluate(caret.pane, `!${RENAME_BOX}`), Boolean, 3000);
  say("editor-ts-f2-opens-the-rename-box", Boolean(box && closed), `${caret.seen}, rename box ${Boolean(box)}, closed by Escape ${Boolean(closed)}`);

  const json = await menuAt(ctx, BROKEN_JSON, "name");
  const offered = SYMBOL_ITEMS.filter((item) => json.labels.includes(item));
  const formats = json.labels.includes(FORMAT_ITEM);
  say("editor-json-menu-has-no-symbol-actions", json.labels.length > 0 && offered.length === 0 && formats, `symbol items shown ${JSON.stringify(offered)}, ${FORMAT_ITEM} ${formats}; ${json.seen}, labels ${JSON.stringify(json.labels)}`);
}
