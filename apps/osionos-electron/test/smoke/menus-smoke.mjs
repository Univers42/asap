// Right-click menus as main pops them (ctxmenu audit 2026-12-15), run by `native-smoke.sh menus`
// with no ASAP_FRAME_MENUS: a real X right-click (xdotool) on a tree row and in the terminal makes
// main pop a native menu, which is its own X window. The checks read that window's place: at the
// pointer, wholly on the screen even at its bottom-right edge, and gone after Escape or a press
// elsewhere. The header menu and Monaco's Paste are the page's and the editor's own menus.
// Caveat: a native menu is "a new visible X window at least 60 px tall" (machines-boxes.mjs), so a
// box opened at the same moment would be taken for the menu; its items are not read, only its place.
// A second right-click while a menu is up must open exactly one menu there: GTK only closes the first
// and hands the page a lone release (measured 2026-12-16), which main replays as a press (asap #241).
import { renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { cdp, pageTarget, sleep } from "./smoke-cdp.mjs";
import { page, until } from "./machines-page.mjs";
import { FILES_PAGE, frames, paneIframe, treeRow } from "./machines-frames.mjs";
import { geometryOf, visibleWindows, xdotool } from "./machines-boxes.mjs";
import { stopApp } from "./machines-procs.mjs";
import { DISK, DISK_ROOT, diskPage } from "./files-disk-fixture.mjs";
import { IFRAME, treeOfThisComputer } from "./files-steps-disk.mjs";
import { MENU_ITEMS, menuEntry } from "./files-steps-menus.mjs";
import { clipboardWrite } from "./files-clipboard.mjs";
import { SLOT, evaluator, openFromMenu, terminalTarget } from "./terminal-view-check.mjs";
import { allTargets, waitFor } from "./web-tab-preview-kit.mjs";

const OUT = "/out";
const SCREEN = { w: 1440, h: 900 };
const NEAR_PX = 4;
const verdicts = [];
const say = (name, pass, detail) => verdicts.push(`${pass ? "PASS" : "FAIL"} ${name} — ${detail}`);
const info = (name, detail) => verdicts.push(`INFO ${name} — ${detail}`);
const rowOf = (name) => `${treeRow(name)}?.querySelector("div")`;
const DOM_ROW_MENU = `Boolean(document.querySelector('[aria-label="Explorer actions"]'))`;
const HEADER_MENU = `[aria-label="This computer actions"]`;
// The sidebar's "Explorer" title: a press there changes nothing, where the header's would fold the section.
const EXPLORER_LABEL = `[...document.querySelectorAll("aside *, nav *, div")].find((n) => n.childElementCount === 0 && n.textContent.trim() === "Explorer")`;
const HEADER = `[...document.querySelectorAll('section[aria-label="This computer"] button')].find((n) => n.textContent.trim() === "This computer")`;

const tall = (id) => (geometryOf(id)?.h ?? 0) >= 60;
const onScreen = (g) => g && g.x >= 0 && g.y >= 0 && g.x + g.w <= SCREEN.w && g.y + g.h <= SCREEN.h;
// A corner of the menu at the pointer: GTK flips the menu left or up when it would leave the screen.
const atPointer = (g, at) => g && [g.x, g.x + g.w].some((x) => Math.abs(x - at.x) <= NEAR_PX) && [g.y, g.y + g.h].some((y) => Math.abs(y - at.y) <= NEAR_PX);
// Or slid along the screen edge: GTK clamps on x rather than flipping (measured 2026-12-15), so one
// edge is at the pointer and the pointer is within the menu's span on the other axis.
const within = (lo, span, v) => v >= lo - NEAR_PX && v <= lo + span + NEAR_PX;
const byPointer = (g, at) => atPointer(g, at) || (g && ((within(g.x, g.w, at.x) && [g.y, g.y + g.h].some((y) => Math.abs(y - at.y) <= NEAR_PX)) || (within(g.y, g.h, at.y) && [g.x, g.x + g.w].some((x) => Math.abs(x - at.x) <= NEAR_PX))));

// A press with the X pointer, which is the one main's menu.popup() places a menu at.
async function xPress(ctx, point, button) {
  const place = await ctx.p.evaluate("({ x: window.screenX, y: window.screenY })");
  const at = { x: Math.round(place.x + point.x), y: Math.round(place.y + point.y) };
  xdotool("mousemove", "--sync", String(at.x), String(at.y));
  await sleep(150);
  xdotool("click", String(button));
  return at;
}

// Right-clicks at `point` (window coordinates); the menu window that opened, or null after 4 s.
async function popAt(ctx, point) {
  const known = visibleWindows();
  const at = await xPress(ctx, point, 3);
  const id = await until(async () => [...visibleWindows()].find((w) => !known.has(w) && tall(w)) ?? null, Boolean, 4000);
  return { at, id, box: id ? geometryOf(id) : null };
}

const goneIn = (id, ms = 3000) => until(async () => !visibleWindows().has(id), Boolean, ms);
const rowPoint = (ctx, name) => until(() => ctx.fr.at(ctx.tree, IFRAME, rowOf(name)));

async function rowMenuAtPointer(ctx) {
  const menu = await popAt(ctx, await rowPoint(ctx, DISK.renameMenu));
  const domMenu = await ctx.fr.evaluate(ctx.tree, DOM_ROW_MENU);
  if (menu.id) ctx.p.screen("native-row-menu");
  say("row-menu-native-at-pointer", Boolean(menu.id) && atPointer(menu.box, menu.at) && onScreen(menu.box) && !domMenu,
    `pointer ${JSON.stringify(menu.at)}, menu window ${JSON.stringify(menu.box)}, frame's own menu ${domMenu ? "drawn" : "absent"}`);
  if (!menu.id) return false;
  xdotool("key", "Escape");
  say("row-menu-escape-closes", await goneIn(menu.id), `window ${menu.id} after Escape: ${visibleWindows().has(menu.id) ? "still up" : "gone"}`);
  return true;
}

// A left press in another frame (the file pane) or on the main page closes the menu.
async function pressElsewhereCloses(ctx, name, where) {
  const menu = await popAt(ctx, await rowPoint(ctx, DISK.renameMenu));
  const point = menu.id ? await where() : null;
  if (point) await xPress(ctx, point, 1);
  say(name, Boolean(menu.id && point) && await goneIn(menu.id), `menu ${menu.id ? "opened" : "not opened"}, pressed at ${JSON.stringify(point)}, after: ${menu.id && visibleWindows().has(menu.id) ? "still up" : "gone"}`);
}

async function secondRightClick(ctx) {
  const first = await popAt(ctx, await rowPoint(ctx, DISK.renameMenu));
  if (!first.id) return say("row-menu-second-right-click", false, "the first menu did not open");
  const known = visibleWindows();
  const at = await xPress(ctx, await rowPoint(ctx, DISK.renameF2), 3);
  await sleep(1000);
  const fresh = [...visibleWindows()].filter((w) => !known.has(w) && tall(w)).map(geometryOf);
  const firstUp = visibleWindows().has(first.id);
  info("row-menu-second-right-click", `first menu ${firstUp ? "still up" : "closed"}, new menus ${JSON.stringify(fresh)} for the press at ${JSON.stringify(at)}`);
  say("row-menu-second-right-click-opens-one-there", !firstUp && fresh.length === 1 && byPointer(fresh[0], at), `first ${firstUp ? "up" : "closed"}, ${fresh.length} new`);
  for (const id of visibleWindows()) if (!known.has(id) && tall(id)) xdotool("key", "Escape");
}

async function headerMenu(ctx) {
  const at = await ctx.p.centre(HEADER);
  if (at) await ctx.p.clickAt(at.x, at.y, 1, "right");
  const shown = at ? await until(() => ctx.p.evaluate(`(() => { const m = document.querySelector(${JSON.stringify(HEADER_MENU)}); if (!m) return null; const r = m.getBoundingClientRect(); const last = [...m.querySelectorAll("[role=menuitem]")].at(-1)?.getBoundingClientRect(); return { x: r.x, y: r.y, items: [...m.querySelectorAll("[role=menuitem]")].map((n) => n.textContent.trim()), onTop: [[r.x + 12, r.y + 12], [last.x + 12, last.y + last.height / 2]].every(([x, y]) => Boolean(document.elementFromPoint(x, y)?.closest(${JSON.stringify(HEADER_MENU)}))) }; })()`), Boolean, 4000) : null;
  await sleep(400);
  await ctx.p.shot("this-computer-header-menu");
  const want = ["Add Folder…", "Refresh", "Collapse All"];
  // onTop: its first and last items are what a press there hits, not the tree frame drawn beside it.
  say("header-menu-offers-add-refresh-collapse", Boolean(shown) && want.every((l) => shown.items.includes(l)) && shown.onTop, `pressed at ${JSON.stringify(at)}, menu ${JSON.stringify(shown)}`);
  await ctx.p.key("Escape");
  say("header-menu-escape-closes", Boolean(await until(() => ctx.p.evaluate(`!document.querySelector(${JSON.stringify(HEADER_MENU)})`), Boolean, 2000)), "after Escape");
}

// Monaco's own Paste in a file pane: before its frame was granted clipboard-read (DesktopFileTab
// allow=), the read threw NotAllowedError and nothing was pasted.
async function monacoPaste(ctx, pane) {
  const marker = `smoke-monaco-paste-${Date.now()}`;
  const written = await clipboardWrite(ctx.c, marker);
  const lines = `document.querySelector(".monaco-editor .view-lines")`;
  const spot = await ctx.fr.press(pane, paneIframe, lines) && await ctx.fr.rightPress(pane, paneIframe, lines);
  const pasteAt = `(() => { const r = ${menuEntry("Paste")}?.getBoundingClientRect(); return r && r.width ? { x: r.x + r.width / 2, y: r.y + r.height / 2 } : null; })()`;
  const shown = spot ? await until(() => ctx.fr.evaluate(pane, pasteAt), Boolean, 4000) : null;
  if (shown) await sleep(300);
  const chosen = shown ? await ctx.fr.press(pane, paneIframe, menuEntry("Paste")) : false;
  const text = chosen ? await until(() => ctx.fr.evaluate(pane, `${lines}?.innerText ?? ""`), (t) => String(t).includes(marker), 5000) : null;
  const refused = ctx.fr.events().map((e) => JSON.stringify(e.params ?? "")).filter((t) => t.includes("NotAllowedError")).length;
  say("monaco-paste-reads-the-clipboard", written === true && Boolean(text) && refused === 0, `clipboard set ${JSON.stringify(written)}, Paste ${shown ? (chosen ? "chosen" : "not pressed") : `not shown (items ${await ctx.fr.evaluate(pane, `${MENU_ITEMS}.length`)})`}, marker ${text ? "in the editor" : "absent"}, NotAllowedError logged ${refused}`);
  if (text) await ctx.p.key("z", "KeyZ", 2);
  else await ctx.p.key("Escape");
}

// The terminal's menu opened at the slot's bottom-right corner, where a menu at the pointer would
// run off the window: it must stay wholly on the screen.
async function terminalMenuAtEdge(ctx) {
  const why = await openFromMenu(ctx.c);
  const target = why ? null : await terminalTarget();
  if (!target) return say("terminal-menu-native-on-screen", false, why || "no terminal view");
  await sleep(1500);
  const corner = await ctx.p.evaluate(`(() => { const r = ${SLOT}?.getBoundingClientRect(); return r && { x: r.right - 30, y: r.bottom - 30 }; })()`);
  const win = await ctx.p.evaluate(`({ x: screenX, y: screenY, w: outerWidth, h: outerHeight })`);
  const term = cdp(target.webSocketDebuggerUrl);
  await term.ready;
  const inView = evaluator(term);
  await inView(`(() => { window.__presses = []; for (const type of ["mousedown", "contextmenu"]) window.addEventListener(type, (e) => window.__presses.push([type, e.button, e.clientX, e.clientY, String(e.target?.className).slice(0, 40)]), true); })()`);
  const menu = corner ? await popAt(ctx, corner) : { id: null };
  if (menu.id) ctx.p.screen("native-terminal-menu-at-edge");
  // When main drew nothing: whether VS Code drew its own menu, and what the press landed on in the view.
  const seen = menu.id ? "" : `, view: ${JSON.stringify(await inView(`({ pop: typeof window.osionosTerminal?.popMenu, domMenu: Boolean(document.querySelector(".context-view .monaco-menu")), xterm: Boolean(document.querySelector(".xterm")), presses: window.__presses, size: innerWidth + "x" + innerHeight })`))}`;
  term.close();
  say("terminal-menu-native-on-screen", Boolean(menu.id) && onScreen(menu.box) && byPointer(menu.box, menu.at),
    `window ${JSON.stringify(win)}, pointer ${JSON.stringify(menu.at)}, menu window ${JSON.stringify(menu.box)}${seen}`);
  if (menu.id) { xdotool("key", "Escape"); await goneIn(menu.id); }
}

// The native row menu on an .html file: for a page the frame sends open, preview, livePreview first,
// and main labels those "Open", "Open Preview to the Side" and "Open Live Preview" (pinned against
// the frame's table in test/host-menu.test.js). Before main knew livePreview it threw on the id and
// drew no menu at all, so the check is that the menu opens and its 2nd and 3rd rows act. Sandboxed,
// each opens a preview view; under --no-sandbox (BD6, the container) main answers the no-web-tab
// notice instead, which only an open-as-page request reaches, and the view checks SKIP.
// Caveat: a row is clicked by its position in the menu window, not found by its label: rows 29 px
// apart from 17 px down (GTK's default theme on Xvfb, measured on 01-native-row-menu.png 2026-12-15).
// Another theme or font size, or a row inserted above them, misses and fails as "no answer", while
// a swapped label passes here and fails the unit test instead; 0N-native-html-row-menu.png shows them.
// Under BD6 the notice is the same for both rows, so there a swap of rows 2 and 3 is not caught here.
const FIRST_ROW_PX = 17;
const ROW_PITCH_PX = 29;
const previewViews = async () => (await allTargets()).filter((t) => t.type === "page" && t.url.startsWith("asap-preview://") && t.url.endsWith(`/${DISK.page}`));
const NO_WEB_TAB = `[...document.querySelectorAll("[role=alert]")].find((n) => n.textContent.trim().startsWith("Web tabs are turned off"))`;
const DISMISS = `${NO_WEB_TAB}?.querySelector("button")?.click()`;

async function chooseRow(ctx, index) {
  const known = new Set((await allTargets()).map((t) => t.id));
  const menu = await popAt(ctx, await rowPoint(ctx, DISK.page));
  if (!menu.id) return { menu, view: null, notice: false };
  await ctx.p.screen("native-html-row-menu");
  await sleep(300);
  xdotool("mousemove", "--sync", String(menu.box.x + 60), String(menu.box.y + FIRST_ROW_PX + ROW_PITCH_PX * index));
  await sleep(150);
  xdotool("click", "1");
  const answer = await waitFor(async () => {
    const view = (await previewViews()).find((t) => !known.has(t.id));
    if (view) return { view, notice: false };
    return (await ctx.fr.evaluate(ctx.tree, `Boolean(${NO_WEB_TAB})`)) ? { view: null, notice: true } : null;
  }, 10_000) ?? { view: null, notice: false };
  if (visibleWindows().has(menu.id)) xdotool("key", "Escape");
  if (answer.notice) await ctx.fr.evaluate(ctx.tree, DISMISS);
  return { menu, ...answer };
}

// A save the editor's way (temp, then rename) that a live preview shows within 5 s.
async function reloadsOnSave(view) {
  const client = cdp(view.webSocketDebuggerUrl);
  await client.ready;
  const marker = `saved ${Date.now()}`;
  const temp = join(DISK_ROOT, `.${DISK.page}.tmp`);
  writeFileSync(temp, diskPage(marker));
  renameSync(temp, join(DISK_ROOT, DISK.page));
  const shown = await waitFor(async () => (await evaluator(client)(`document.getElementById("m")?.textContent`)) === marker, 5000);
  client.close();
  return Boolean(shown);
}

const answered = (r) => `menu ${r.menu.id ? "opened" : "not opened"}, ${r.view ? `preview view ${r.view.url}` : r.notice ? "the no-web-tab notice" : "no preview view and no notice in 10 s"}`;

async function htmlRowPreviews(ctx) {
  const sandboxed = (await ctx.p.evaluate(`typeof window.osionosDesktop?.browser?.open === "function"`)) === true;
  const side = await chooseRow(ctx, 1);
  const live = await chooseRow(ctx, 2);
  if (!sandboxed) {
    say("html-row-menu-open-preview-to-the-side-reaches-main", side.notice, answered(side));
    say("html-row-menu-open-live-preview-reaches-main", live.notice, answered(live));
    for (const name of ["html-row-menu-open-preview-to-the-side", "html-row-menu-open-live-preview"]) verdicts.push(`SKIP ${name} — no web tab under --no-sandbox (BD6)`);
    return;
  }
  say("html-row-menu-open-preview-to-the-side", Boolean(side.view), answered(side));
  const reloaded = live.view ? await reloadsOnSave(live.view) : false;
  say("html-row-menu-open-live-preview", Boolean(live.view) && reloaded, `${answered(live)}, a save ${reloaded ? "shown" : "not shown in 5 s"}`);
}

let c; let fr;
try {
  await sleep(8000);
  c = cdp((await pageTarget()).webSocketDebuggerUrl);
  await c.ready;
  for (const domain of ["Runtime", "Log", "Page"]) await c.send(`${domain}.enable`);
  const p = page(c, process.env.SMOKE_SHOTS || OUT);
  fr = frames(p);
  const ctx = { p, c, fr, say, info };
  ctx.tree = await treeOfThisComputer(ctx);
  if (ctx.tree) {
    const before = new Set((await fr.live()).map((f) => f.id));
    await fr.press(ctx.tree, IFRAME, rowOf(DISK.save));
    const pane = await fr.find((u, f) => u.startsWith(FILES_PAGE) && !before.has(f.id), `Boolean(document.querySelector(".monaco-editor .view-lines"))`, 15_000);
    say("file-pane-opens", Boolean(pane), pane ? pane.url : "no editor frame in 15 s");
    if (await rowMenuAtPointer(ctx)) {
      if (pane) await pressElsewhereCloses(ctx, "row-menu-press-in-another-frame-closes", () => fr.at(pane, paneIframe, `document.querySelector(".monaco-editor .view-lines")`));
      await pressElsewhereCloses(ctx, "row-menu-press-on-the-page-closes", () => p.centre(EXPLORER_LABEL));
      await secondRightClick(ctx);
    }
    await headerMenu(ctx);
    if (pane) await monacoPaste(ctx, pane);
    await htmlRowPreviews(ctx);
  }
  await terminalMenuAtEdge(ctx);
} catch (error) {
  say("driver", false, `threw: ${error?.stack?.split("\n").slice(0, 3).join(" ") ?? error}`);
} finally {
  fr?.close();
  c?.close();
}

const summary = verdicts.join("\n");
writeFileSync(`${OUT}/menus-summary.txt`, summary);
console.log(summary);
stopApp();
process.exit(verdicts.some((line) => line.startsWith("FAIL")) ? 1 : 0);
