// "This computer" writes in the files smoke, on the folder files-disk-fixture.mjs granted before the
// app opened: Allow edits… through main's box, a rename from the row menu and one by F2, a delete
// by the Delete key that goes to the Trash or is refused as no-trash (U8, printed either way), and
// two deletes main refuses before any box: a symlink (LF61 v) and a folder holding .git (LF61 iii).
// Caveat: "in the Trash" means a file named trash-me* under $HOME/.local/share/Trash/files or a
// /tmp/.Trash-<uid>/files; a trash kept anywhere else reads as a permanent delete, so FAIL (never a
// pass). A box that should not open is waited for 10 s; a box drawn later than that is missed.
import { existsSync, lstatSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { until } from "./machines-page.mjs";
import { FILES_PAGE, treeRow } from "./machines-frames.mjs";
import { CANCEL, YES_SECOND } from "./machines-boxes.mjs";
import { rows } from "./machines-steps-folder.mjs";
import { chooseItem, closeMenu, focusRow, itemOf, nameInput, openMenu } from "./machines-tree.mjs";
import { DISK, DISK_ROOT, LINK_TARGET_BODY } from "./files-disk-fixture.mjs";
import { stepsPaste } from "./files-steps-paste.mjs";
import { stepsHost } from "./files-steps-host.mjs";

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
async function treeOfThisComputer(ctx) {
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

async function allowEdits(ctx) {
  const { p, box, say, info, tree } = ctx;
  const opened = await openMenu(ctx, tree, IFRAME, rowOf(DISK.renameMenu));
  say("this-computer-menu-at-the-pointer", Boolean(opened?.atPointer && opened.inside && itemOf(opened.menu, "Allow edits…")), opened ? `menu at ${Math.round(opened.menu.left)},${Math.round(opened.menu.top)} ${Math.round(opened.menu.width)}x${Math.round(opened.menu.height)} in ${opened.menu.w}x${opened.menu.h} for a press at ${opened.press.x},${opened.press.y}, at pointer ${opened.atPointer}, inside ${opened.inside}, items ${JSON.stringify(opened.menu.items.map((i) => i.label))}` : "no menu after a right-click");
  if (!opened) return false;
  box.settle();
  await box.pace();
  const chosen = await chooseItem(ctx, tree, IFRAME, "Allow edits…");
  const name = await box.answer(YES_SECOND, () => p.screen("this-computer-allow-edits-box"));
  info("this-computer-allow-edits-box", `chosen ${Boolean(chosen)}, box ${JSON.stringify(name)}`);
  const again = await until(() => openMenu(ctx, tree, IFRAME, rowOf(DISK.renameMenu)), (o) => o && !itemOf(o.menu, "Allow edits…"), 8000);
  const ok = Boolean(name && again && itemOf(again.menu, "Rename") && !itemOf(again.menu, "Rename").disabled);
  say("this-computer-allow-edits-turns-writes-on", ok, `box ${name ? "answered" : "never opened"}, menu after ${JSON.stringify(again?.menu.items.map((i) => `${i.label}${i.disabled ? " (held)" : ""}`))}`);
  await closeMenu(ctx, tree);
  return ok;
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

export async function stepsDisk(ctx) {
  ctx.tree = await treeOfThisComputer(ctx);
  if (!ctx.tree || !(await allowEdits(ctx))) return;
  await renames(ctx);
  await stepsPaste(ctx);
  await deleteToTrash(ctx);
  const linkKept = () => { try { return lstatSync(join(DISK_ROOT, DISK.link)).isSymbolicLink() && bytes(join(DISK_ROOT, DISK.linkTarget)) === LINK_TARGET_BODY; } catch { return false; } };
  await refusedDelete(ctx, "this-computer-symlink-delete-refused", DISK.link, LINES.link, linkKept);
  await refusedDelete(ctx, "this-computer-git-folder-delete-refused", DISK.git, LINES.git, () => here(DISK.git, ".git", "HEAD"));
  await stepsHost(ctx);
}
