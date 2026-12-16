// "This computer" writes in the files smoke, on the folder files-disk-fixture.mjs granted before the
// app opened: every write offered on arrival (MW35), a rename from the row menu and one by F2 and a
// save from a tab, all with no box, Make read-only holding them and Allow edits… lifting the hold
// through main's box, a delete by the Delete key that goes to the Trash or is refused as no-trash
// (U8, printed either way), and two deletes main refuses before any box: a symlink (LF61 v) and a
// folder holding .git (LF61 iii). Two same-frame pointer drags run before the hold
// (files-steps-same-frame.mjs).
// Caveat: "in the Trash" means a file named trash-me* under $HOME/.local/share/Trash/files or a
// /tmp/.Trash-<uid>/files; a trash kept anywhere else reads as a permanent delete, so FAIL (never a
// pass). A box that should not open is waited for 10 s; a box drawn later than that is missed.
import { existsSync, lstatSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { until } from "./machines-page.mjs";
import { FILES_PAGE, tabTitles, treeRow } from "./machines-frames.mjs";
import { CANCEL, YES_SECOND } from "./machines-boxes.mjs";
import { rows } from "./machines-steps-folder.mjs";
import { holdAndLift } from "./machines-steps-hold.mjs";
import { menuText, typeAtEnd } from "./machines-steps-write.mjs";
import { chooseItem, closeMenu, drawRow, focusRow, itemOf, nameInput, openMenu } from "./machines-tree.mjs";
import { DISK, DISK_ROOT, LINK_TARGET_BODY } from "./files-disk-fixture.mjs";
import { stepsPaste } from "./files-steps-paste.mjs";
import { stepsHost } from "./files-steps-host.mjs";
import { stepsSameFrame } from "./files-steps-same-frame.mjs";

export const IFRAME = `document.querySelector('section[aria-label="This computer"] iframe')`;
const RENAMED_MENU = "renamed-by-menu.txt";
const RENAMED_F2 = "renamed-by-f2.txt";
export const LINES = {
  noTrash: "This could not be moved to the Trash, so it was not deleted.",
  link: "This is a link, and ASAP does not delete links yet.",
  git: "This is, holds or leads into a .git folder, which ASAP leaves as it is.",
};
export const NOTICE = `document.querySelector("[role=alert]")?.innerText ?? null`;
const rowOf = (name) => `${treeRow(name)}?.querySelector("div")`;
const here = (...parts) => existsSync(join(DISK_ROOT, ...parts));
const bytes = (file) => { try { return readFileSync(file, "utf8"); } catch { return null; } };
const listed = (dir) => { try { return readdirSync(dir); } catch { return []; } };

export function trashed(name) {
  const homeTrash = join(process.env.HOME ?? "/tmp/home", ".local/share/Trash/files");
  const mountTrashes = listed("/tmp").filter((n) => n.startsWith(".Trash-")).map((n) => join("/tmp", n, "files"));
  return [homeTrash, ...mountTrashes].find((dir) => listed(dir).some((n) => n.startsWith(name.replace(/\.txt$/, "")))) ?? null;
}

// The Explorer's section opened, and its files frame drawn with the fixture's rows.
export async function treeOfThisComputer(ctx) {
  const { p, fr, say } = ctx;
  await p.evaluate(`(() => {
    const section = document.querySelector('section[aria-label="This computer"]');
    const frame = section?.querySelector("iframe");
    if (!section || !frame || frame.getBoundingClientRect().height > 0) return;
    [...section.querySelectorAll("button")].find((n) => n.textContent.trim() === "This computer")?.click();
  })()`);
  const tree = await fr.find((u) => u.startsWith(FILES_PAGE) && !u.includes("?machine="), `Boolean(${treeRow(DISK.renameMenu)})`, 20_000);
  const seen = tree ? await fr.evaluate(tree, rows) : await p.evaluate(`${IFRAME}?.src ?? "no iframe"`);
  say("this-computer-lists-the-granted-folder", Boolean(tree), tree ? `rows ${JSON.stringify(seen)}` : `no frame with ${DISK.renameMenu}; section iframe ${JSON.stringify(seen)}`);
  return tree;
}

// MW35: the granted folder offers every write on arrival; a row has no folder switch (asap #238).
async function editsOnArrival(ctx) {
  const { say, tree } = ctx;
  const opened = await openMenu(ctx, tree, IFRAME, rowOf(DISK.renameMenu));
  const menu = opened?.menu;
  say("this-computer-menu-at-the-pointer", Boolean(opened?.atPointer && opened.inside), opened ? `menu at ${Math.round(menu.left)},${Math.round(menu.top)} ${Math.round(menu.width)}x${Math.round(menu.height)} in ${menu.w}x${menu.h} for a press at ${opened.press.x},${opened.press.y}, at pointer ${opened.atPointer}, inside ${opened.inside}` : "no menu after a right-click");
  const open = ["Rename", "Delete"].every((label) => itemOf(menu, label) && !itemOf(menu, label).disabled);
  say("this-computer-menu-offers-writes-on-arrival", open && !menu?.reason && !itemOf(menu, "Make read-only") && !itemOf(menu, "Allow edits…"), `items ${menuText(menu)}, reason ${JSON.stringify(menu?.reason)}`);
  if (opened) await closeMenu(ctx, tree);
  return Boolean(opened);
}

async function landed(ctx, from, to) {
  const moved = await until(() => Promise.resolve(here(to) && !here(from)), Boolean, 8000);
  const shown = await until(() => ctx.fr.evaluate(ctx.tree, rows), (l) => l?.includes(to), 8000);
  return { ok: moved && Boolean(shown?.includes(to)), how: `on disk ${moved}, rows ${JSON.stringify(shown)}` };
}

async function renames(ctx) {
  const { p, say, tree } = ctx;
  const opened = await openMenu(ctx, tree, IFRAME, rowOf(DISK.renameMenu));
  if (opened) await chooseItem(ctx, tree, IFRAME, "Rename");
  const typed = opened && await nameInput(ctx, tree, `Rename ${DISK.renameMenu}`, RENAMED_MENU);
  const byMenu = await landed(ctx, DISK.renameMenu, RENAMED_MENU);
  say("this-computer-rename-from-the-menu", byMenu.ok, `menu ${Boolean(opened)}, typed ${typed}, ${byMenu.how}`);
  const focused = await focusRow(ctx, tree, IFRAME, DISK.renameF2, DISK.anchor);
  if (focused) await p.key("F2");
  const typedF2 = focused && await nameInput(ctx, tree, `Rename ${DISK.renameF2}`, RENAMED_F2);
  const byF2 = await landed(ctx, DISK.renameF2, RENAMED_F2);
  say("this-computer-f2-rename", byF2.ok, `focused ${focused}, typed ${typedF2}, ${byF2.how}`);
  await p.shot("this-computer-after-rename");
}

// Focus `name`, press Delete, answer a box with `keys` if one opens; the box's name or null.
async function deleteKey(ctx, name, keys, shot) {
  const { p, box, tree } = ctx;
  await box.pace();
  const focused = await focusRow(ctx, tree, IFRAME, name, DISK.anchor);
  box.settle();
  if (focused) await p.key("Delete");
  const boxName = focused ? await box.answer(keys, shot ? () => p.screen(shot) : undefined) : null;
  return { focused, boxName };
}

// U8: the owner says yes; the file is in a Trash, or main refused it as no-trash and it stays.
async function deleteToTrash(ctx) {
  const { say, info, fr, tree } = ctx;
  const { focused, boxName } = await deleteKey(ctx, DISK.trash, YES_SECOND, "this-computer-delete-box");
  const settled = await until(async () => {
    const notice = await fr.evaluate(tree, NOTICE).catch(() => null);
    return !here(DISK.trash) || notice?.includes(LINES.noTrash) ? { gone: !here(DISK.trash), notice } : null;
  }, Boolean, 10_000);
  const where = settled?.gone ? trashed(DISK.trash) : null;
  const outcome = !settled ? "neither" : settled.gone ? (where ? "trash" : "gone-without-trash") : "no-trash";
  info("u8-trash", outcome === "trash" ? `moved to the Trash: ${where}` : outcome === "no-trash" ? `refused: ${JSON.stringify(LINES.noTrash)}; ${DISK.trash} still on disk` : outcome);
  say("this-computer-delete-goes-to-trash-or-is-refused", Boolean(boxName) && (outcome === "trash" || outcome === "no-trash"), `focused ${focused}, box ${JSON.stringify(boxName)}, outcome ${outcome}`);
}

// A delete main refuses before asking: the notice says why, no box opens, nothing on disk changes.
async function refusedDelete(ctx, verdict, name, line, unchanged) {
  const { say, fr, tree } = ctx;
  const { focused, boxName } = await deleteKey(ctx, name, CANCEL);
  const notice = await until(() => fr.evaluate(tree, NOTICE), (t) => t?.includes(line), 5000);
  const kept = unchanged();
  say(verdict, focused && !boxName && Boolean(notice?.includes(line)) && kept, `focused ${focused}, box ${boxName ? `opened ${JSON.stringify(boxName)} (cancelled)` : "none"}, notice ${JSON.stringify(notice)}, disk ${kept ? "unchanged" : "changed"}`);
}

// MW35: a file of the granted folder opens as a tab and its save lands on disk with no box.
async function saveWithNoBox(ctx) {
  const { p, fr, box, say, tree } = ctx;
  const file = join(DISK_ROOT, DISK.save);
  const before = new Set((await fr.live()).map((f) => f.id));
  await drawRow(fr, tree, rowOf(DISK.save));
  await fr.press(tree, IFRAME, rowOf(DISK.save));
  ctx.filePane = await fr.find((u, f) => u.startsWith(FILES_PAGE) && !u.includes("?machine=") && !before.has(f.id), `Boolean(document.querySelector(".monaco-editor .view-lines"))`, 15_000);
  if (!ctx.filePane) return say("this-computer-save-lands-with-no-box", false, `no file pane; tabs ${JSON.stringify(await p.evaluate(tabTitles))}`);
  const want = `${DISK.save}\nSaved by ASAP.`;
  await typeAtEnd(ctx, "Saved by ASAP.");
  await p.key("s", "KeyS", 2);
  const got = await until(() => Promise.resolve(bytes(file)), (b) => b === want, 8000);
  say("this-computer-save-lands-with-no-box", got === want && box.quiet(), `bytes ${JSON.stringify(got)}, box opened ${!box.quiet()}`);
  await p.shot("this-computer-saved");
}

export async function stepsDisk(ctx) {
  ctx.tree = await treeOfThisComputer(ctx);
  if (!ctx.tree || !(await editsOnArrival(ctx))) return;
  ctx.box.settle();
  await renames(ctx);
  await saveWithNoBox(ctx);
  ctx.say("this-computer-renames-ask-no-box", ctx.box.quiet(), ctx.box.quiet() ? "the menu rename, the F2 rename and the save opened no box" : "a window opened during the renames or the save");
  await stepsSameFrame(ctx);
  if (!(await holdAndLift(ctx, { frame: ctx.tree, iframe: IFRAME, row: RENAMED_MENU, prefix: "this-computer-" }))) return;
  await stepsPaste(ctx);
  await deleteToTrash(ctx);
  const linkKept = () => { try { return lstatSync(join(DISK_ROOT, DISK.link)).isSymbolicLink() && bytes(join(DISK_ROOT, DISK.linkTarget)) === LINK_TARGET_BODY; } catch { return false; } };
  await refusedDelete(ctx, "this-computer-symlink-delete-refused", DISK.link, LINES.link, linkKept);
  await refusedDelete(ctx, "this-computer-git-folder-delete-refused", DISK.git, LINES.git, () => here(DISK.git, ".git", "HEAD"));
  await stepsHost(ctx);
}
