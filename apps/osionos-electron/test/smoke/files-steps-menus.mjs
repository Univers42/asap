// One item from each right-click menu the workbench ruling added (WB3, design U1), as a person
// reaches it in the files smoke: the file editor's body (Monaco's own items beside ours), the
// tab strip, the Explorer's Open to the Side, and the terminal's Paste, which reads through main.
// Caveat: Monaco's menu is found by its rendered class names (.monaco-menu .action-label) through
// every shadow root, so a Monaco release that renames them reads FAIL (noisy, safe). The body is
// pressed at the pane's centre, which is inside the editor only while the file view fills the
// pane. The terminal check sees the marker in the rows, not that the shell received it as one paste.
import { realpathSync } from "node:fs";
import { join } from "node:path";
import { until } from "./machines-page.mjs";
import { paneIframe, treeRow } from "./machines-frames.mjs";
import { chooseItem, closeMenu, openMenu } from "./machines-tree.mjs";
import { sleep } from "./smoke-cdp.mjs";
import { clipboardText, clipboardWrite } from "./files-clipboard.mjs";
import { evaluator } from "./terminal-view-check.mjs";
import { DISK, DISK_ROOT } from "./files-disk-fixture.mjs";
import { stepsUnsaved } from "./files-steps-unsaved.mjs";

const IFRAME = `document.querySelector('section[aria-label="This computer"] iframe')`;
const FILE = DISK.linkTarget;
const rowOf = (name) => `${treeRow(name)}?.querySelector("div")`;
const MONACO_DEFAULTS = ["Go to Definition", "Peek", "Change All Occurrences", "Format Document", "Command Palette", "Cut", "Copy", "Paste"];

// The enabled items of the open Monaco/VS Code menu in this document, through its shadow roots.
export const MENU_ITEMS = `(() => {
  const found = [];
  const walk = (root) => {
    for (const node of root.querySelectorAll("*")) if (node.shadowRoot) walk(node.shadowRoot);
    found.push(...root.querySelectorAll(".monaco-menu .action-item:not(.disabled) .action-menu-item"));
  };
  walk(document);
  return found;
})()`;
const menuLabels = `${MENU_ITEMS}.map((n) => n.querySelector(".action-label")?.textContent.trim()).filter(Boolean)`;
export const menuEntry = (label) => `${MENU_ITEMS}.find((n) => n.querySelector(".action-label")?.textContent.trim() === ${JSON.stringify(label)})`;
const paneFrames = `[...document.querySelectorAll("iframe")].filter((f) => f.src.startsWith("app://files/") && !f.closest("aside") && !f.closest("section") && f.closest("[data-tab-visible]")).length`;
const tabOf = (name) => `[...document.querySelectorAll("[data-tab-id]")].find((t) => t.getAttribute("title") === ${JSON.stringify(name)})`;
const tabItem = (label) => `[...document.querySelectorAll('[aria-label="Tab actions"] [role=menuitem]')].find((n) => n.textContent.trim() === ${JSON.stringify(label)})`;

const fileOnDisk = () => realpathSync(join(DISK_ROOT, FILE));

// Puts a marker on the clipboard so a copy that did nothing cannot pass on the last step's text.
async function markClipboard(ctx, step) {
  const marker = `smoke-${step}-${Date.now()}`;
  const written = await clipboardWrite(ctx.c, marker);
  return written === true ? marker : null;
}

const clipboardBecomes = (ctx, want) => until(() => clipboardText(ctx.c), (text) => text === want, 5000);

async function openFile(ctx) {
  const opened = await openMenu(ctx, ctx.tree, IFRAME, rowOf(FILE));
  const chosen = opened ? await chooseItem(ctx, ctx.tree, IFRAME, "Open") : false;
  if (opened && !chosen) await closeMenu(ctx, ctx.tree);
  return Boolean(chosen) && Boolean(await until(() => ctx.p.evaluate(`Boolean(${tabOf(FILE)})`), Boolean, 8000));
}

// The pane frame where the editor's menu opened; null when no frame shows one.
const frameWithMenu = (ctx) => until(async () => {
  for (const frame of await ctx.fr.live()) if (frame.id !== ctx.tree.id && (await ctx.fr.evaluate(frame, `${MENU_ITEMS}.length`).catch(() => 0)) > 0) return frame;
  return null;
}, Boolean, 4000);

async function editorBodyCopiesPath(ctx) {
  const want = fileOnDisk();
  const marker = await markClipboard(ctx, "editor");
  const editor = await until(async () => {
    for (const frame of await ctx.fr.live()) if (frame.id !== ctx.tree.id && await ctx.fr.evaluate(frame, `Boolean(document.querySelector(".monaco-editor .view-lines"))`).catch(() => false)) return frame;
    return null;
  }, Boolean, 15_000);
  // As a user does after the terminal step held focus: a left click into the text, then the
  // right-click. Pressed on the editor's own lines, as the unsaved step types into them.
  const lines = `document.querySelector(".monaco-editor .view-lines")`;
  const centre = editor && await ctx.fr.press(editor, paneIframe, lines) && await ctx.fr.rightPress(editor, paneIframe, lines);
  const frame = centre ? await frameWithMenu(ctx) : null;
  const labels = frame ? await ctx.fr.evaluate(frame, menuLabels) : [];
  await ctx.p.shot("file-editor-body-menu");
  ctx.info("file-editor-menu-monaco-defaults", `shown ${JSON.stringify(MONACO_DEFAULTS.filter((l) => labels.includes(l)))}, not shown ${JSON.stringify(MONACO_DEFAULTS.filter((l) => !labels.includes(l)))}; all ${JSON.stringify(labels)}`);
  const chosen = frame ? await ctx.fr.press(frame, paneIframe, menuEntry("Copy Path")) : false;
  const hit = chosen || !centre ? null : await ctx.p.evaluate(`(() => { const n = document.elementFromPoint(${centre.x}, ${centre.y}); return n ? n.tagName + " pane=" + (n === ${paneIframe}) + " visible=" + Boolean(n.closest("[data-tab-visible]")) + " src=" + n.getAttribute("src") : null; })()`);
  if (!chosen) await ctx.p.key("Escape");
  const got = chosen ? await clipboardBecomes(ctx, want) : null;
  ctx.say("file-editor-menu-copy-path", Boolean(marker) && Boolean(chosen) && got === want, `editor ${editor ? "drawn" : "not drawn in 15 s"}, pressed at ${JSON.stringify(centre)} on ${hit}, menu ${frame ? "opened" : "not seen"}, chosen ${Boolean(chosen)}, clipboard ${JSON.stringify(got)}, want ${JSON.stringify(want)}`);
}

async function tabMenuCopiesPath(ctx) {
  const want = fileOnDisk();
  const marker = await markClipboard(ctx, "tab");
  const at = await ctx.p.centre(tabOf(FILE));
  if (at) await ctx.p.clickAt(at.x, at.y, 1, "right");
  const shown = at ? await until(() => ctx.p.evaluate(`Boolean(${tabItem("Copy Path")})`), Boolean, 4000) : false;
  const labels = shown ? await ctx.p.evaluate(`[...document.querySelectorAll('[aria-label="Tab actions"] [role=menuitem]')].map((n) => n.textContent.trim())`) : [];
  await ctx.p.shot("file-tab-menu");
  const chosen = shown ? await ctx.p.press(tabItem("Copy Path")) : false;
  if (!chosen) await ctx.p.key("Escape");
  const got = chosen ? await clipboardBecomes(ctx, want) : null;
  ctx.say("file-tab-menu-copy-path", Boolean(marker) && chosen && got === want, `items ${JSON.stringify(labels)}, clipboard ${JSON.stringify(got)}, want ${JSON.stringify(want)}`);
}

async function explorerOpensToTheSide(ctx) {
  const before = await ctx.p.evaluate(paneFrames);
  const opened = await openMenu(ctx, ctx.tree, IFRAME, rowOf(FILE));
  const chosen = opened ? await chooseItem(ctx, ctx.tree, IFRAME, "Open to the Side") : false;
  if (opened && !chosen) await closeMenu(ctx, ctx.tree);
  const after = await until(() => ctx.p.evaluate(paneFrames), (n) => n === before + 1, 8000);
  const tabs = await ctx.p.evaluate(`[...document.querySelectorAll("[data-tab-id]")].filter((t) => t.getAttribute("title") === ${JSON.stringify(FILE)}).length`);
  await ctx.p.shot("explorer-open-to-the-side");
  ctx.say("explorer-open-to-the-side", Boolean(chosen) && after === before + 1 && tabs >= 2, `chosen ${Boolean(chosen)}, file panes ${before} → ${after}, ${tabs} tabs titled ${FILE}`);
}

// A right-click at the view's centre, then VS Code's own Paste: main reads the clipboard (LF25).
async function terminalMenuPastes(ctx, term) {
  const marker = await markClipboard(ctx, "paste");
  const inTerm = evaluator(term);
  const rowsText = `[...document.querySelectorAll(".xterm-rows")].map((r) => r.innerText).join("\\n")`;
  const centre = await inTerm(`(() => { const r = document.querySelector(".xterm-screen")?.getBoundingClientRect(); return r && r.width ? { x: r.x + r.width / 2, y: r.y + r.height / 2 } : null; })()`);
  // WHY: the view refuses a clipboard read for one second after it is asked to show (KEY_HOLD_MS).
  await sleep(1500);
  // As a user does: a left click into the view, then the right-click.
  if (centre) for (const button of ["left", "right"]) for (const type of ["mouseMoved", "mousePressed", "mouseReleased"]) await term.send("Input.dispatchMouseEvent", { type, x: centre.x, y: centre.y, button, buttons: type === "mousePressed" ? (button === "left" ? 1 : 2) : 0, clickCount: 1 });
  const pasteAt = `(() => { const r = ${menuEntry("Paste")}?.getBoundingClientRect(); return r && r.width ? { x: r.x + r.width / 2, y: r.y + r.height / 2 } : null; })()`;
  const shown = centre ? await until(() => inTerm(pasteAt), Boolean, 4000) : null;
  // WHY: the context view places the menu after its first paint; the first rectangle can be stale.
  if (shown) await sleep(300);
  const paste = shown ? await inTerm(pasteAt) : null;
  const labels = paste ? await inTerm(menuLabels) : [];
  const creates = ["New Terminal", "Split Terminal"].filter((label) => labels.includes(label));
  ctx.say("terminal-menu-offers-new-and-split", creates.length === 2, `offered ${JSON.stringify(creates)} of New Terminal, Split Terminal`);
  if (paste) await ctx.p.screen("terminal-menu");
  if (paste) for (const type of ["mouseMoved", "mousePressed", "mouseReleased"]) await term.send("Input.dispatchMouseEvent", { type, x: paste.x, y: paste.y, button: "left", buttons: type === "mousePressed" ? 1 : 0, clickCount: 1 });
  const rows = marker && paste ? await until(() => inTerm(rowsText), (out) => String(out).includes(marker), 5000) : "";
  const pasted = Boolean(marker) && String(rows).includes(marker);
  // Leaves the prompt empty for the next step: Ctrl+U clears the pasted line.
  if (pasted) await term.send("Input.insertText", { text: "\u0015" });
  // On a miss, whether main answers a direct read now tells a refused read from a menu that never ran.
  const direct = pasted ? null : await inTerm(`window.osionosTerminal.readClipboard().then((t) => t === ${JSON.stringify(marker)} ? "the marker" : JSON.stringify(t))`);
  const still = pasted ? null : await inTerm(`(() => { try { const at = ${JSON.stringify(paste)}; const hit = at && document.elementFromPoint(at.x, at.y); return JSON.stringify({ items: ${MENU_ITEMS}.length, focus: document.hasFocus(), first: ${JSON.stringify(shown)}, at, hit: hit ? hit.tagName + "." + String(hit.className).slice(0, 40) : null }); } catch (e) { return "probe threw " + e.message; } })()`);
  ctx.say("terminal-menu-paste-reads-through-main", pasted, `menu ${paste ? "opened" : "not seen"}, items ${JSON.stringify(labels)}, marker ${pasted ? "in the rows" : `absent; main's direct read gives ${direct}, menu items still shown ${still}, rows end ${JSON.stringify(String(rows).slice(-200))}`}`);
}

export async function stepsMenus(ctx, term) {
  if (term) await terminalMenuPastes(ctx, term);
  const open = await openFile(ctx);
  ctx.say("file-opens-in-a-tab", open, `${FILE} ${open ? "opened" : "has no tab"}`);
  if (open) {
    // WHY: the tab's press first: after the terminal view held the keyboard, the page's first
    // synthetic press into a frame went nowhere (every merged-head smoke run until this order).
    await tabMenuCopiesPath(ctx);
    await editorBodyCopiesPath(ctx);
    await stepsUnsaved(ctx);
  }
  await explorerOpensToTheSide(ctx);
}
