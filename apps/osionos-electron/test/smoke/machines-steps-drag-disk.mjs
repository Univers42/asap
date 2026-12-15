// A row dragged between This computer's frame and a machine's (groot ruling machines-writes MW78,
// MW83): an Alt copy from Local onto Roam's drop, a cut the same way, and an Alt copy from Roam
// into Local's anchor, each through main's box. Then the negative: a drag called off with Escape
// mid-way, whose nonce is replayed on Roam as a drop, must move nothing, ask nothing and say the drag
// ended. Last, one plain drag inside Local's own frame, beside Roam's: the frame claims that row
// and main moves it into the anchor (MW84, MW89), then one onto a folder scrolled into view by the drag.
// Caveat: a container with no working Trash proves only the cut's refusal before its box (MW30, U8),
// as the files smoke's cut does; the cut's landing is then the unit tests' and the Mac run's. The
// replay is a CDP drop (trusted to the page) carrying the nonce the source frame wrote; it proves
// main refuses a spent nonce, not that no other route could reach main. The same-frame drag reads
// its outcome after 6 s, so a slower move reads FAIL. Disk effects are read in
// bounded polls of 15 s; a slower link reads FAIL, never a pass.
import { existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { sleep } from "./smoke-cdp.mjs";
import { until } from "./machines-page.mjs";
import { FILES_PAGE, treeRow } from "./machines-frames.mjs";
import { toggleSections } from "./machines-steps-hold.mjs";
import { pointerDrag, rowPoints } from "./machines-tree.mjs";
import { DISK_ROOT } from "./files-disk-fixture.mjs";
import { LINES } from "./files-steps-disk.mjs";
import { MIME, NOTICE, RECORDER, LOG, carried, detail, drag } from "./machines-steps-drag.mjs";
import { TRACE_RECORDER, TRACE_START, TRACE_LOG, brief } from "./files-steps-same-frame.mjs";
import { edgeScroll, seedEdge } from "./machines-steps-drag-edge.mjs";

const LOCAL_IFRAME = `document.querySelector('section[aria-label="This computer"] iframe')`;
const ANCHOR = "anchor";
const NAMES = { copyOut: "copy-to-machine.txt", out: "to-machine.txt", back: "to-computer.txt", escaped: "escaped.txt", same: "a-same-frame.txt" };
const BODIES = { copyOut: "copied onto the machine\n", out: "cut from this computer\n", back: "copied onto this computer\n", escaped: "never moves\n", same: "moved inside one frame\n" };
const ENDED = "This drag ended or timed out before it landed";
const bytes = (file) => { try { return readFileSync(file, "utf8"); } catch { return null; } };
const settled = (probe, ms = 15_000) => until(() => Promise.resolve(probe()), Boolean, ms);
const titled = (open, prefix) => `[...document.querySelectorAll('button[aria-expanded="${open}"][aria-controls]')].map((b) => b.title).filter((t) => t.startsWith(${JSON.stringify(prefix)}))`;
// The nonce the source frame wrote, read back in the bubble phase after the row's own handler.
const KEEP_NONCE = `(() => {
  window.__mw83 = null;
  if (!window.__mw83installed) window.addEventListener("dragstart", (e) => { window.__mw83 = e.dataTransfer?.getData(${JSON.stringify(MIME)}) || null; });
  window.__mw83installed = true;
  return true;
})()`;

function seed(dirs) {
  writeFileSync(join(DISK_ROOT, NAMES.copyOut), BODIES.copyOut);
  writeFileSync(join(DISK_ROOT, NAMES.out), BODIES.out);
  writeFileSync(join(DISK_ROOT, NAMES.escaped), BODIES.escaped);
  writeFileSync(join(DISK_ROOT, NAMES.same), BODIES.same);
  writeFileSync(join(dirs.inbox, NAMES.back), BODIES.back);
  seedEdge();
}

async function localFrame(ctx) {
  const frame = await ctx.fr.find((u) => u.startsWith(FILES_PAGE) && !u.includes("?machine="), `Boolean(${treeRow(NAMES.same)})`, 20_000);
  return frame ? { frame, iframe: LOCAL_IFRAME } : null;
}

const up = (end) => () => ({ source: existsSync(end.source), target: existsSync(end.target) });
const said = (answer, end) => `box ${JSON.stringify(answer.title)}, while up ${JSON.stringify(answer.during)}, target ${JSON.stringify(bytes(end.target))}, source ${JSON.stringify(bytes(end.source))}, notices ${JSON.stringify(answer.notices)}, points ${JSON.stringify(answer.points)}`;
const dismiss = (line) => `[...document.querySelectorAll("[role=alert]")].find((n) => n.innerText.includes(${JSON.stringify(line)}))?.querySelector('button[aria-label="Dismiss"], button')?.click()`;

async function copyOut(ctx, local, roam, dirs) {
  const end = { source: join(DISK_ROOT, NAMES.copyOut), target: join(dirs.drop, NAMES.copyOut) };
  const copy = await drag(ctx, { from: local, name: NAMES.copyOut, to: roam, onto: dirs.dropRow, alt: true, whileUp: up(end), shot: "machines-drag-copy-to-machine-box" });
  const landed = copy.rows && await settled(() => bytes(end.target) === BODIES.copyOut);
  ctx.say("computer-to-machine-alt-drag-carries-alt", copy.rows && carried(copy, true), copy.rows ? detail(copy) : "rows not found");
  ctx.say("computer-to-machine-alt-drag-asks-then-copies", Boolean(copy.title) && copy.during?.target === false && Boolean(landed) && bytes(end.source) === BODIES.copyOut, said(copy, end));
}

// MW30, U8: with no working Trash the cut is refused before its box, nothing placed and no probe left.
async function cutOut(ctx, local, roam, dirs) {
  const { say, info, box, fr } = ctx;
  const end = { source: join(DISK_ROOT, NAMES.out), target: join(dirs.drop, NAMES.out) };
  const cut = await drag(ctx, { from: local, name: NAMES.out, to: roam, onto: dirs.dropRow, alt: false, whileUp: up(end), shot: "machines-drag-to-machine-box" });
  say("computer-to-machine-drag-carries-only-the-nonce", cut.rows && carried(cut, false), cut.rows ? detail(cut) : "rows not found");
  const refused = cut.rows && !cut.title && cut.notices?.[1]?.includes(LINES.noTrash);
  if (refused) {
    const probes = readdirSync(DISK_ROOT).filter((n) => n.startsWith(".asap-trash-check-"));
    info("computer-to-machine-cut", "no-trash before the box (this container has no working Trash)");
    say("computer-to-machine-cut-refused-before-its-box", box.quiet() && !existsSync(end.target) && bytes(end.source) === BODIES.out && probes.length === 0, `${said(cut, end)}, probes ${JSON.stringify(probes)}`);
    await fr.evaluate(roam.frame, dismiss(LINES.noTrash));
    return;
  }
  const moved = cut.rows && await settled(() => bytes(end.target) === BODIES.out && !existsSync(end.source));
  say("computer-to-machine-drag-asks-then-moves", Boolean(cut.title) && cut.during?.target === false && Boolean(moved), said(cut, end));
}

async function copyBack(ctx, local, roam, dirs) {
  const end = { source: join(dirs.inbox, NAMES.back), target: join(DISK_ROOT, ANCHOR, NAMES.back) };
  const copy = await drag(ctx, { from: roam, name: NAMES.back, to: local, onto: ANCHOR, alt: true, whileUp: up(end), shot: "machines-drag-to-computer-box" });
  const landed = copy.rows && await settled(() => bytes(end.target) === BODIES.back);
  ctx.say("machine-to-computer-alt-drag-carries-alt", copy.rows && carried(copy, true), copy.rows ? detail(copy) : "rows not found");
  ctx.say("machine-to-computer-alt-drag-asks-then-copies", Boolean(copy.title) && copy.during?.target === false && Boolean(landed) && bytes(end.source) === BODIES.back, said(copy, end));
}

async function replay(ctx, to, nonce) {
  for (const type of ["dragEnter", "dragOver", "drop"]) {
    await ctx.c.send("Input.dispatchDragEvent", { type, x: to.x, y: to.y, data: { items: [{ mimeType: MIME, data: nonce }], dragOperationsMask: 17 } });
    await sleep(80);
  }
}

// MW83 negative: Escape ends the drag (dragend "none" revokes the nonce), so its replay is refused.
async function escapedThenReplayed(ctx, local, roam, dirs) {
  const { fr, box, say } = ctx;
  const source = join(DISK_ROOT, NAMES.escaped);
  const target = join(dirs.drop, NAMES.escaped);
  await box.pace();
  box.settle();
  for (const end of [local, roam]) await fr.evaluate(end.frame, RECORDER);
  await fr.evaluate(local.frame, KEEP_NONCE);
  const [from, to] = await Promise.all([fr.at(local.frame, local.iframe, `${treeRow(NAMES.escaped)}?.querySelector("div")`), fr.at(roam.frame, roam.iframe, `${treeRow(dirs.dropRow)}?.querySelector("div")`)]);
  if (!from || !to) return say("escaped-drag-replay-is-refused", false, "rows not found");
  await pointerDrag(ctx, from, to, { escape: true });
  const nonce = await until(() => fr.evaluate(local.frame, "window.__mw83"), Boolean, 3000);
  const ended = JSON.parse(await fr.evaluate(local.frame, LOG)).find((e) => e.type === "dragend");
  const quietAfterEscape = box.quiet() && !existsSync(target);
  if (nonce) await replay(ctx, to, nonce);
  const notice = await until(() => fr.evaluate(roam.frame, NOTICE), (n) => n?.includes(ENDED), 8000);
  await sleep(1500);
  const unmoved = bytes(source) === BODIES.escaped && !existsSync(target);
  say("escaped-drag-replay-is-refused", Boolean(nonce) && ended?.effect === "none" && quietAfterEscape && Boolean(notice) && unmoved && box.quiet(),
    `nonce ${nonce ? "captured" : "missing"}, dragend ${JSON.stringify(ended)}, quiet after Escape ${quietAfterEscape}, notice ${JSON.stringify(notice)}, source kept ${bytes(source) === BODIES.escaped}, target ${existsSync(target)}, box quiet ${box.quiet()}`);
}

// MW84, MW89: one drag inside Local's own frame; the claim must name the dragged row. Local's tree
// shows 98 px (3.5 rows) beside Roam (measured 2026-12-15), so the source is named to sort as the
// first file, in view together with the anchor folder; a row further down cannot be aimed at.
async function sameFrame(ctx, local) {
  const { fr, box, info, say } = ctx;
  const source = join(DISK_ROOT, NAMES.same);
  const target = join(DISK_ROOT, ANCHOR, NAMES.same);
  await box.pace();
  box.settle();
  await fr.evaluate(local.frame, RECORDER);
  const found = await fr.evaluate(local.frame, TRACE_RECORDER(treeRow(ANCHOR)));
  await fr.evaluate(local.frame, TRACE_START);
  const [from, to] = await rowPoints(ctx, local.frame, local.iframe, NAMES.same, ANCHOR);
  if (!from || !to) return say("same-frame-drag-after-blur", false, "rows not found");
  const retarget = () => fr.at(local.frame, local.iframe, `${treeRow(ANCHOR)}?.querySelector("div")`).catch(() => null);
  const over = await pointerDrag(ctx, from, to, { retarget });
  const moved = await settled(() => existsSync(target) && !existsSync(source), 6000);
  const seen = JSON.parse(await fr.evaluate(local.frame, LOG));
  const trace = JSON.parse(await fr.evaluate(local.frame, TRACE_LOG));
  const claimed = trace.find((e) => e.type === "claim")?.answer;
  info("same-frame-drag-after-blur-trace", `found ${JSON.stringify(found)}; ${brief(trace)}`);
  say("same-frame-drag-after-blur", moved && claimed === NAMES.same && box.quiet() && bytes(target) === BODIES.same,
    `${moved ? "moved" : "did not move"}, claimed ${JSON.stringify(claimed)}; aimed ${JSON.stringify(to)} released ${JSON.stringify(over)}, box ${box.quiet() ? "none" : "opened"}, frame saw ${JSON.stringify(seen)}, notice ${JSON.stringify(await fr.evaluate(local.frame, NOTICE))}`);
}

// Runs with Roam and This computer open and Studio closed, so both frames get their height.
export async function computerDragSteps(ctx, roam, dirs) {
  const { p, say } = ctx;
  seed(dirs);
  const toggled = [...((await p.evaluate(titled(true, "Studio"))) ?? []), ...((await p.evaluate(titled(false, "This computer"))) ?? [])];
  await toggleSections(p, toggled);
  try {
    const local = await localFrame(ctx);
    const listed = local && await until(() => ctx.fr.evaluate(roam.frame, `Boolean(${treeRow(NAMES.back)})`), Boolean, 15_000);
    if (!listed) return say("computer-drag-rows-listed", false, `Local frame ${Boolean(local)}, ${NAMES.back} in Roam ${Boolean(listed)}`);
    await copyOut(ctx, local, roam, dirs);
    await cutOut(ctx, local, roam, dirs);
    await copyBack(ctx, local, roam, dirs);
    await escapedThenReplayed(ctx, local, roam, dirs);
    await sameFrame(ctx, local);
    await edgeScroll(ctx, local);
  } finally {
    await toggleSections(p, toggled);
  }
}
