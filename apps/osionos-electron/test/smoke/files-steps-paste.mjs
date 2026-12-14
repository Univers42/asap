// Copy, cut, paste and duplicate on "This computer" (groot ruling machines-writes MW21-MW32, MW33 step
// 1: local to local), on the fixture's two granted folders: Cmd/Ctrl+C then +V on a row, a Cancel in
// main's box, Duplicate from the row menu, and Ctrl+X in one folder then Ctrl+V on a folder of the
// other. Each paste must land under a free "copy" name, never over a file; a cut's source must still be
// on disk while main's box is up and leave only once the copy holds the same bytes.
// Caveat: main's box is proven main's by being a new X window while no element of the page or the
// files frame holds its words; xdotool reads its title, not its text, so the words are kept only as
// a screenshot. "Only after verify" is read before and after the box; the order inside the run is
// the unit test's (host-fs-cut.test.js), a copy this small lands faster than any poll could see.
// A container with no working Trash proves only the kept-source half of MW30, never the trashing.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { until } from "./machines-page.mjs";
import { treeRow } from "./machines-frames.mjs";
import { CANCEL, YES_SECOND } from "./machines-boxes.mjs";
import { rows } from "./machines-steps-folder.mjs";
import { chooseItem, focusRow, openMenu } from "./machines-tree.mjs";
import { DISK, DISK_ROOT, OTHER, OTHER_ROOT } from "./files-disk-fixture.mjs";
import { IFRAME, LINES, NOTICE, trashed } from "./files-steps-disk.mjs";

const CTRL = 2;
const COPY_1 = "copy-me copy.txt";
const COPY_2 = "copy-me copy 2.txt";
const bytes = (file) => { try { return readFileSync(file, "utf8"); } catch { return null; } };
// Words of main's box (desktop-transfer-box.js) that no renderer string carries.
const BOX_WORDS = ["Files arrive without the run permission.", "will be moved to the Trash from"];
const inPage = (words) => `${JSON.stringify(words)}.some((w) => document.body.innerText.includes(w))`;

async function clipKey(ctx, name, letter, anchor) {
  const focused = await focusRow(ctx, ctx.tree, IFRAME, name, anchor);
  if (focused) await ctx.p.key(letter, `Key${letter.toUpperCase()}`, CTRL);
  return focused;
}

// The box after a paste: its title, whether the page or the frame drew its words, then `keys`.
async function answered(ctx, keys, shot, whileUp = () => null) {
  const { p, fr, box, tree } = ctx;
  let seen = null;
  const name = await box.answer(keys, async () => {
    const drawn = [await p.evaluate(inPage(BOX_WORDS)), await fr.evaluate(tree, inPage(BOX_WORDS))];
    seen = { inRenderer: drawn.some(Boolean), during: whileUp() };
    await p.screen(shot);
  });
  return { name, ...seen };
}

const shows = (ctx, name) => until(() => ctx.fr.evaluate(ctx.tree, rows), (l) => l?.includes(name), 8000);

async function copyPaste(ctx) {
  const { say, box } = ctx;
  const source = join(DISK_ROOT, DISK.copy);
  const before = bytes(source);
  await box.pace();
  box.settle();
  const clipped = await clipKey(ctx, DISK.copy, "c", DISK.anchor);
  const pasted = clipped && await clipKey(ctx, DISK.copy, "v", DISK.anchor);
  const cancel = pasted ? await answered(ctx, CANCEL, "paste-copy-box-cancel") : { name: null };
  await new Promise((r) => setTimeout(r, 1500));
  const none = !existsSync(join(DISK_ROOT, COPY_1));
  say("paste-cancel-writes-nothing", Boolean(cancel.name) && none && bytes(source) === before, `clip ${clipped}, box ${JSON.stringify(cancel.name)}, copy on disk ${!none}`);
  await box.pace();
  box.settle();
  await clipKey(ctx, DISK.copy, "c", DISK.anchor);
  await clipKey(ctx, DISK.copy, "v", DISK.anchor);
  const yes = await answered(ctx, YES_SECOND, "paste-copy-box");
  say("paste-box-is-mains", Boolean(yes.name) && yes.inRenderer === false, `box ${JSON.stringify(yes.name)}, its words in the renderer ${yes.inRenderer}`);
  const landed = await until(() => Promise.resolve(bytes(join(DISK_ROOT, COPY_1))), (b) => b === before, 8000);
  const listed = await shows(ctx, COPY_1);
  say("paste-lands-as-a-copy-never-over", landed === before && bytes(source) === before && Boolean(listed?.includes(COPY_1)), `${COPY_1} ${JSON.stringify(landed)}, source ${JSON.stringify(bytes(source))}, rows ${JSON.stringify(listed)}`);
}

async function duplicate(ctx) {
  const { say, box, tree } = ctx;
  await box.pace();
  box.settle();
  const opened = await openMenu(ctx, tree, IFRAME, `${treeRow(DISK.copy)}?.querySelector("div")`);
  if (opened) await chooseItem(ctx, tree, IFRAME, "Duplicate");
  const answer = opened ? await answered(ctx, YES_SECOND, "duplicate-box") : { name: null };
  const landed = await until(() => Promise.resolve(bytes(join(DISK_ROOT, COPY_2))), Boolean, 8000);
  say("duplicate-takes-the-next-copy-name", landed === bytes(join(DISK_ROOT, DISK.copy)) && bytes(join(DISK_ROOT, COPY_1)) !== null, `menu ${JSON.stringify(opened?.menu.items.map((i) => i.label))}, box ${JSON.stringify(answer.name)}, ${COPY_2} ${JSON.stringify(landed)}`);
}

async function cutAcrossRoots(ctx) {
  const { say, info, box, fr, tree } = ctx;
  const source = join(DISK_ROOT, DISK.cut);
  const target = join(OTHER_ROOT, OTHER.inbox, DISK.cut);
  const before = bytes(source);
  await box.pace();
  box.settle();
  const clipped = await clipKey(ctx, DISK.cut, "x", DISK.anchor);
  const pasted = clipped && await clipKey(ctx, OTHER.inbox, "v", OTHER.inbox);
  const up = () => ({ source: existsSync(source), target: existsSync(target) });
  const answer = pasted ? await answered(ctx, YES_SECOND, "cut-box", up) : { name: null };
  const settled = await until(async () => {
    const notice = await fr.evaluate(tree, NOTICE).catch(() => null);
    return bytes(target) === before && (!existsSync(source) || notice) ? { gone: !existsSync(source), notice } : null;
  }, Boolean, 10_000);
  const where = settled?.gone ? trashed(DISK.cut) : null;
  // U8 as in the delete step: a Trash that refuses at run time (this container has none) keeps
  // the source whole and says so; the copy is still verified in place.
  const kept = !settled?.gone && bytes(source) === before && settled?.notice?.includes(LINES.noTrash);
  const outcome = !settled ? "neither" : settled.gone ? (where ? "trash" : "gone-without-trash") : kept ? "no-trash" : "kept-unsaid";
  info("cut-source", outcome === "trash" ? `in the Trash: ${where}` : `${outcome}, notice ${JSON.stringify(settled?.notice)}`);
  say("cut-box-is-mains", Boolean(answer.name) && answer.inRenderer === false, `box ${JSON.stringify(answer.name)}, its words in the renderer ${answer.inRenderer}`);
  say("cut-source-stays-while-asked", answer.during?.source === true && answer.during?.target === false, `while the box was up ${JSON.stringify(answer.during)}`);
  say("cut-moves-verified-then-trashes-the-source", (outcome === "trash" || outcome === "no-trash") && bytes(target) === before, `clip ${clipped}, paste ${pasted}, target ${JSON.stringify(bytes(target))}, outcome ${outcome}`);
}

export async function stepsPaste(ctx) {
  await copyPaste(ctx);
  await duplicate(ctx);
  await cutAcrossRoots(ctx);
}
