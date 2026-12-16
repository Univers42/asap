// A row dragged from one machine's frame onto another's (groot ruling machines-writes MW69-MW78):
// a real X pointer drag from Studio's Projects onto Roam's Inbox moves the file (a drop is a cut),
// and one back with Alt held copies it. Each frame is both a source and a target here. The source
// frame must say only the nonce's type and never text/plain (MW73, MW76), and main's box must ask
// before anything lands, as for a paste between roots.
// Caveat: every machine of the fixture serves one filesystem (machines-fixture.mjs), so this proves
// the frame-to-frame path through main, not a copy between two disks (transfer-across-drag.test.js
// runs one between a machine and This computer, without a pointer). The drag assumes a bare Xvfb with no window decorations (machines-tree.mjs).
// Disk effects are read in bounded polls of 15 s; a slower link reads FAIL, never a pass.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { until } from "./machines-page.mjs";
import { treeRow } from "./machines-frames.mjs";
import { YES_SECOND } from "./machines-boxes.mjs";
import { drawRow, pointerDrag } from "./machines-tree.mjs";

export const MIME = "application/x-asap-drag";
const NAMES = { cut: "drag-me.txt", copy: "drag-copy.txt" };
const BODIES = { cut: "dragged between machines\n", copy: "copied back by a drag\n" };
const bytes = (file) => { try { return readFileSync(file, "utf8"); } catch { return null; } };
const settled = (probe) => until(() => Promise.resolve(probe()), Boolean, 15_000);

// What the frame's own page saw of the drag: installed once per frame (a second listener set would
// only double the log) and emptied before each drag. It records, it never handles. The last
// dragover is read in the bubble phase: seen but not prevented means the frame refused the drop.
export const RECORDER = `(() => {
  window.__mw78 = [];
  window.__mw78over = null;
  if (window.__mw78installed) return true;
  window.__mw78installed = true;
  window.addEventListener("dragover", (e) => { window.__mw78over = { count: (window.__mw78over?.count ?? 0) + 1, prevented: e.defaultPrevented, effect: e.dataTransfer?.dropEffect, alt: e.altKey, row: e.target?.closest?.("[role=treeitem]")?.textContent?.slice(0, 40) ?? null, at: Math.round(performance.timeOrigin + performance.now()) }; });
  for (const type of ["dragstart", "drop", "dragend"]) window.addEventListener(type, (e) => {
    window.__mw78.push({ type, at: Math.round(performance.timeOrigin + performance.now()), trusted: e.isTrusted, alt: e.altKey, types: [...(e.dataTransfer?.types ?? [])], effect: e.dataTransfer?.dropEffect, allowed: e.dataTransfer?.effectAllowed });
  }, true);
  return true;
})()`;
export const NOTICE = "[...document.querySelectorAll('[role=alert]')].map((n) => n.textContent).join(' | ')";
export const LOG = "JSON.stringify([...(window.__mw78 ?? []), { type: 'over', ...(window.__mw78over ?? { count: 0 }) }])";

export async function drag(ctx, { from, name, to, onto, alt, whileUp, shot }) {
  const { fr, box, p } = ctx;
  await box.pace();
  box.settle();
  await fr.evaluate(from.frame, RECORDER);
  await fr.evaluate(to.frame, RECORDER);
  // The trees are virtual lists: a row below the drawn ones is not in the page until the tree scrolls to it.
  await Promise.all([drawRow(fr, from.frame, treeRow(name)), drawRow(fr, to.frame, treeRow(onto))]);
  const [start, end] = await Promise.all([fr.at(from.frame, from.iframe, `${treeRow(name)}?.querySelector("div")`), fr.at(to.frame, to.iframe, `${treeRow(onto)}?.querySelector("div")`)]);
  if (!start || !end) return { rows: false };
  const retarget = () => fr.at(to.frame, to.iframe, `${treeRow(onto)}?.querySelector("div")`).catch(() => null);
  const over = await pointerDrag(ctx, start, end, { alt, retarget });
  let during = null;
  const title = await box.answer(YES_SECOND, async () => { during = whileUp(); await p.screen(shot ?? `machines-drag-${alt ? "copy" : "cut"}-box`); });
  const source = JSON.parse(await fr.evaluate(from.frame, LOG));
  const target = JSON.parse(await fr.evaluate(to.frame, LOG));
  const notices = await Promise.all([from.frame, to.frame].map((frame) => fr.evaluate(frame, NOTICE)));
  if (!title) await p.screen(`${shot ?? "machines-drag"}-unanswered`);
  const after = await fr.at(to.frame, to.iframe, `${treeRow(onto)}?.querySelector("div")`);
  return { rows: true, title, during, source, target, notices, points: { start, end, over, after } };
}

// MW73/MW76: the source frame offers the nonce's type and no text/plain; the target's drop is trusted.
export function carried(answer, alt) {
  const began = answer.source.find((e) => e.type === "dragstart");
  const ended = answer.source.find((e) => e.type === "dragend");
  const dropped = answer.target.find((e) => e.type === "drop");
  return Boolean(began?.trusted && ended?.types.includes(MIME) && !ended.types.includes("text/plain")
    && ended.allowed === "copyMove" && dropped?.trusted && dropped.alt === alt);
}
export const detail = (answer) => `box ${JSON.stringify(answer.title)}, source saw ${JSON.stringify(answer.source)}, target saw ${JSON.stringify(answer.target)}`;

export async function dragSteps(ctx, studio, roam, dirs) {
  const { say } = ctx;
  const cut = { source: join(dirs.studio, NAMES.cut), target: join(dirs.drop, NAMES.cut) };
  const copy = { source: join(dirs.inbox, NAMES.copy), target: join(dirs.studio, dirs.anchor, NAMES.copy) };
  writeFileSync(cut.source, BODIES.cut);
  writeFileSync(copy.source, BODIES.copy);
  const listed = await until(() => Promise.all([ctx.fr.evaluate(studio.frame, `Boolean(${treeRow(NAMES.cut)})`), ctx.fr.evaluate(roam.frame, `Boolean(${treeRow(NAMES.copy)})`)]), (both) => both.every(Boolean), 15_000);
  if (!listed) return say("drag-rows-listed", false, `${NAMES.cut} in Studio and ${NAMES.copy} in Roam not both shown`);

  const up = (end) => () => ({ source: existsSync(end.source), target: existsSync(end.target) });
  const moved = await drag(ctx, { from: studio, name: NAMES.cut, to: roam, onto: dirs.dropRow, alt: false, whileUp: up(cut) });
  const landed = moved.rows && await settled(() => bytes(cut.target) === BODIES.cut && !existsSync(cut.source));
  say("machine-drag-carries-only-the-nonce", moved.rows && carried(moved, false), moved.rows ? detail(moved) : "rows not found");
  say("machine-drag-asks-in-mains-box-first", Boolean(moved.title) && moved.during?.target === false, `box ${JSON.stringify(moved.title)}, while up ${JSON.stringify(moved.during)}, notices ${JSON.stringify(moved.notices)}`);
  say("machine-drag-moves-to-the-other-machine", Boolean(landed), `target ${JSON.stringify(bytes(cut.target))}, source left ${existsSync(cut.source)}`);

  const copied = await drag(ctx, { from: roam, name: NAMES.copy, to: studio, onto: dirs.anchor, alt: true, whileUp: up(copy) });
  const kept = copied.rows && await settled(() => bytes(copy.target) === BODIES.copy);
  say("machine-alt-drag-carries-alt", copied.rows && carried(copied, true), copied.rows ? detail(copied) : "rows not found");
  say("machine-alt-drag-copies-and-keeps-the-source", Boolean(kept) && bytes(copy.source) === BODIES.copy, `target ${JSON.stringify(bytes(copy.target))}, source ${JSON.stringify(bytes(copy.source))}`);
}
