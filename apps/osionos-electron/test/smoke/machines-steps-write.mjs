// Write steps of the machines smoke on machine R's folder (MW, phase 2): the right-click menu at
// the pointer, Allow edits… through main's box, a save that lands on R's disk keeping the file's
// mode, New file / New folder from the menus, and an F2 rename that the open tab follows.
// Caveat: disk effects are read from R's own folder (fx.root, the same filesystem as the sshd), in
// bounded polls of 8 s; a slower link reads FAIL, never a pass. Main disarms the frames while a
// box has the focus, so every gesture after a box starts with a press in the tree (focusRow).
import { existsSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { until } from "./machines-page.mjs";
import { FILES_PAGE, paneIframe, tabTitles, treeRow } from "./machines-frames.mjs";
import { YES_SECOND } from "./machines-boxes.mjs";
import { TEXT_BODY, TEXT_MODE, TEXT_NAME, UNICODE_NAME } from "./machines-fixture.mjs";
import { rows } from "./machines-steps-folder.mjs";
import { areaPoint, chooseItem, closeMenu, focusRow, itemOf, nameInput, openMenu } from "./machines-tree.mjs";

export const EDIT = "Edited in ASAP.";
export const RENAMED = "notes-renamed.txt";
export const MADE_FILE = "made-by-asap.txt";
export const MADE_DIR = "made-folder";
export const ANCHOR = "deep";
const READ_ONLY = "Edits are off for this folder. Choose Allow edits… to turn them on.";

const bytes = (file) => { try { return readFileSync(file, "utf8"); } catch { return null; } };
export const onDisk = (ctx, ...parts) => existsSync(join(ctx.fx.root, ...parts));
const rowOf = (name) => `${treeRow(name)}?.querySelector("div")`;
const menuText = (menu) => JSON.stringify(menu?.items.map((i) => `${i.label}${i.disabled ? " (held)" : ""}`));

// The menu on a file row, before edits are allowed: at the pointer, inside, Rename/Delete held.
async function menuOnRow(ctx) {
  const { p, say, tree, treeIframe } = ctx;
  const opened = await openMenu(ctx, tree, treeIframe, rowOf(TEXT_NAME));
  const menu = opened?.menu;
  say("row-menu-opens-at-the-pointer", Boolean(opened?.atPointer && opened.inside), opened ? `menu at ${Math.round(menu.left)},${Math.round(menu.top)} ${Math.round(menu.width)}x${Math.round(menu.height)} in ${menu.w}x${menu.h}, at pointer ${opened.atPointer}, inside ${opened.inside}` : "no menu after a right-click");
  const held = ["Rename", "Delete"].every((label) => itemOf(menu, label)?.disabled);
  say("row-menu-holds-writes-while-read-only", held && menu?.reason === READ_ONLY && Boolean(itemOf(menu, "Allow edits…")), `items ${menuText(menu)}, reason ${JSON.stringify(menu?.reason)}`);
  await p.shot("menu-on-machine-row");
  return Boolean(menu);
}

async function allowEdits(ctx) {
  const { p, box, say, info, tree, treeIframe } = ctx;
  box.settle();
  await box.pace();
  const chosen = await chooseItem(ctx, tree, treeIframe, "Allow edits…");
  const name = await box.answer(YES_SECOND, () => p.screen("allow-edits-box"));
  info("allow-edits-box", `chosen ${Boolean(chosen)}, box ${JSON.stringify(name)}`);
  const again = await until(() => openMenu(ctx, tree, treeIframe, rowOf(TEXT_NAME)), (o) => o && !itemOf(o.menu, "Allow edits…"), 8000);
  const menu = again?.menu;
  say("allow-edits-turns-writes-on", Boolean(name && menu && !itemOf(menu, "Allow edits…") && itemOf(menu, "Rename") && !itemOf(menu, "Rename").disabled), `box ${name ? "answered" : "never opened"}, menu after ${menuText(menu)}`);
  await closeMenu(ctx, tree);
}

// A save from the open tab: the bytes on R's disk change and the file keeps mode 0640.
async function save(ctx) {
  const { p, c, fr, fx, say, filePane } = ctx;
  if (!filePane) return say("save-lands-on-the-machine", false, "no file pane from step e");
  const file = join(fx.root, TEXT_NAME);
  await fr.press(filePane, paneIframe, `document.querySelector(".monaco-editor .view-lines")`);
  await p.key("End", "End", 2);
  await c.send("Input.insertText", { text: EDIT });
  await p.key("s", "KeyS", 2);
  const want = TEXT_BODY + EDIT;
  const got = await until(() => Promise.resolve(bytes(file)), (b) => b === want, 8000);
  const mode = got === want ? statSync(file).mode & 0o777 : null;
  const alert = await fr.evaluate(filePane, `document.querySelector("[role=alert]")?.innerText ?? null`).catch(() => null);
  say("save-lands-on-the-machine", got === want, got === want ? `R's ${TEXT_NAME} now ends ${JSON.stringify(got.slice(-30))}` : `R's bytes ${JSON.stringify(got)}, pane alert ${JSON.stringify(alert)}`);
  say("save-keeps-the-file-mode", mode === TEXT_MODE, `mode ${mode === null ? "unread" : `0${mode.toString(8)}`}, was 0${TEXT_MODE.toString(8)}`);
}

// One create through a menu: the input labelled `label` takes `name`; R's disk and the tree show it.
async function createVia(ctx, opened, item, label, name, row) {
  const { fr, tree, treeIframe } = ctx;
  if (!opened) return { made: false, how: "no menu" };
  await chooseItem(ctx, tree, treeIframe, item);
  const typed = await nameInput(ctx, tree, label, name);
  const made = await until(() => Promise.resolve(onDisk(ctx, name)), Boolean, 8000);
  const listed = await until(() => fr.evaluate(tree, rows), (l) => l?.includes(row), 8000);
  return { made: made && listed?.includes(row), how: `typed ${typed}, on R ${made}, rows ${JSON.stringify(listed)}` };
}

async function creates(ctx) {
  const { say, info, tree, treeIframe } = ctx;
  await focusRow(ctx, tree, treeIframe, ANCHOR, ANCHOR);
  const file = await createVia(ctx, await openMenu(ctx, tree, treeIframe, rowOf(TEXT_NAME)), "New file", "New file name", MADE_FILE, MADE_FILE);
  say("new-file-from-the-row-menu", file.made, file.how);
  // The empty area's menu creates at the top; a tree with no room below its rows uses a root row's.
  const spot = await areaPoint(ctx, tree, treeIframe);
  if (!spot) info("area-menu", "no empty room below the rows; New folder from the menu on a root file row");
  const opened = await openMenu(ctx, tree, treeIframe, rowOf(UNICODE_NAME), spot);
  const dir = await createVia(ctx, opened, "New folder", "New folder name", MADE_DIR, `${MADE_DIR}/`);
  say("new-folder-from-the-area-menu", dir.made, `${spot ? "area menu" : "row menu"}: ${dir.how}`);
}

// The tab of the renamed file: the old pane when it followed, or the pane showing the new name's text.
async function paneAfterRename(ctx) {
  const { fr, info, filePane } = ctx;
  const alive = filePane && (await fr.live()).some((f) => f.id === filePane.id);
  if (alive) { info("rename-pane", "the open pane followed the rename"); return filePane; }
  const pane = await fr.find((u) => u.startsWith(FILES_PAGE) && !u.includes("?machine="), `(document.querySelector(".monaco-editor .view-lines")?.innerText ?? "").includes(${JSON.stringify(EDIT)})`, 8000);
  info("rename-pane", pane ? "the old pane closed; the renamed file's tab is a new pane" : "no pane shows the renamed file");
  return pane;
}

async function renameF2(ctx) {
  const { p, fr, say, tree, treeIframe } = ctx;
  const focused = await focusRow(ctx, tree, treeIframe, TEXT_NAME, ANCHOR);
  await p.key("F2");
  const typed = focused && await nameInput(ctx, tree, `Rename ${TEXT_NAME}`, RENAMED);
  const moved = await until(() => Promise.resolve(onDisk(ctx, RENAMED) && !onDisk(ctx, TEXT_NAME)), Boolean, 8000);
  const listed = await until(() => fr.evaluate(tree, rows), (l) => l?.includes(RENAMED), 8000);
  say("f2-rename-lands-on-the-machine", moved && listed?.includes(RENAMED), `focused ${focused}, typed ${typed}, on R ${moved}, rows ${JSON.stringify(listed)}`);
  const tabs = await until(() => p.evaluate(tabTitles), (t) => t?.includes(RENAMED), 8000);
  say("rename-the-tab-follows", Boolean(tabs?.includes(RENAMED)), `tabs ${JSON.stringify(tabs)}`);
  ctx.filePane = await paneAfterRename(ctx);
  ctx.fileName = RENAMED;
  await p.shot("after-rename");
}

export async function stepsWrite(ctx) {
  if (!ctx.tree) return ctx.say("write-steps", false, "no folder tree from step d");
  if (!(await menuOnRow(ctx))) return;
  await allowEdits(ctx);
  await save(ctx);
  await creates(ctx);
  await renameF2(ctx);
}
