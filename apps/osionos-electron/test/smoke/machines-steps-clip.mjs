// Copy, cut and paste between two machines (groot ruling machines-writes MW21-MW32, transfer across
// roots): Studio's Projects and Roam's Inbox, each in its own frame, with main holding the one clip of
// the window. Two copies Studio → Roam (the second lands under a free "copy" name, never over the
// first), a cut Studio → Roam and a cut back Roam → Studio. A cut's source must still be on the
// machine while main's box is up and be gone once the target holds the same bytes; no temp is left.
// Caveat: every machine of the fixture serves one filesystem (machines-fixture.mjs), so "two
// machines" are two links, two roots and two frames over the same disk: this proves the routing and
// the boxes, not a copy between two hosts' disks, which the unit test (transfer-across.test.js) runs.
// Disk effects are read in bounded polls of 15 s; a slower link reads FAIL, never a pass.
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { until } from "./machines-page.mjs";
import { machineIframe } from "./machines-frames.mjs";
import { YES_SECOND } from "./machines-boxes.mjs";
import { PASSWD_HOME } from "./machines-fixture.mjs";
import { pickFolder, rows } from "./machines-steps-folder.mjs";
import { toggleSections } from "./machines-steps-hold.mjs";
import { ANCHOR } from "./machines-steps-write.mjs";
import { focusRow } from "./machines-tree.mjs";
import { dragSteps } from "./machines-steps-drag.mjs";
import { computerDragSteps } from "./machines-steps-drag-disk.mjs";

const CTRL = 2;
const INBOX = "Inbox";
const DROP = "drop";
const NAMES = { copy: "clip-me.txt", again: "clip-me copy.txt", cut: "move-me.txt", back: "back.txt" };
const BODIES = { copy: "copied between machines\n", cut: "moved between machines\n", back: "moved back\n" };
// Words of main's box (desktop-transfer-box.js) that no renderer string carries.
const BOX_WORDS = ["Files arrive without the run permission.", "will be permanently deleted from"];
const inPage = (words) => `${JSON.stringify(words)}.some((w) => document.body.innerText.includes(w))`;
const bytes = (file) => { try { return readFileSync(file, "utf8"); } catch { return null; } };
const settled = (probe) => until(() => Promise.resolve(probe()), Boolean, 15_000);
const otherSections = `[...document.querySelectorAll('button[aria-expanded="true"][aria-controls]')].map((b) => b.title).filter((t) => !t.startsWith("Studio") && !t.startsWith("Roam"))`;

// What the frame's visibility looks like (IntersectionObserver v2) and what the page draws over its corners.
// Caveat: one observer entry, at one moment, and four corner points: an overlap away from the corners
// or one that comes later is not named here.
const v2 = `new Promise((done) => { const o = new IntersectionObserver(([e]) => { o.disconnect(); done({ visible: e.isVisible, w: Math.round(e.intersectionRect.width), h: Math.round(e.intersectionRect.height) }); }, { trackVisibility: true, delay: 100 }); o.observe(document.querySelector("[data-workspace-explorer-scroll]") ?? document.body); })`;
const covers = (iframe) => `(() => { const f = ${iframe}; if (!f) return null; const r = f.getBoundingClientRect(); return { rect: [r.x, r.y, r.width, r.height].map(Math.round), at: [[r.x + 2, r.y + 2], [r.right - 3, r.y + 2], [r.x + 2, r.bottom - 3], [r.right - 3, r.bottom - 3]].map(([x, y]) => { const n = document.elementFromPoint(x, y); return n === f ? "frame" : n ? n.tagName + "." + String(n.className).slice(0, 40) : null; }) }; })()`;
async function seen(ctx, tag, ends) {
  for (const [name, end] of Object.entries(ends)) {
    const inside = await ctx.fr.evaluate(end.frame, v2).catch((e) => String(e));
    ctx.info(`clip-${tag}-${name}-visibility`, JSON.stringify({ inside, page: await ctx.p.evaluate(covers(end.iframe)) }));
  }
}

function temps(dir) {
  const found = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (/^\.osionos-[0-9a-f]+\.part$/.test(entry.name)) found.push(join(dir, entry.name));
    if (entry.isDirectory() && !entry.isSymbolicLink()) found.push(...temps(join(dir, entry.name)));
  }
  return found;
}

async function clipKey(ctx, end, name, letter, anchor) {
  const focused = await focusRow(ctx, end.frame, end.iframe, name, anchor);
  if (focused) await ctx.p.key(letter, `Key${letter.toUpperCase()}`, CTRL);
  return focused;
}

// One paste: clip `name` on `from`, paste on the folder row `onto` of `to`, answer main's box with
// its second button. `whileUp` is read while the box is up.
async function paste(ctx, { from, name, letter, fromAnchor, to, onto, shot, whileUp = () => null }) {
  const { p, fr, box } = ctx;
  await box.pace();
  box.settle();
  const clipped = await clipKey(ctx, from, name, letter, fromAnchor);
  const pasted = clipped && await clipKey(ctx, to, onto, "v", onto);
  let seen = null;
  const title = pasted ? await box.answer(YES_SECOND, async () => {
    const drawn = [await p.evaluate(inPage(BOX_WORDS)), await fr.evaluate(from.frame, inPage(BOX_WORDS)), await fr.evaluate(to.frame, inPage(BOX_WORDS))];
    seen = { inRenderer: drawn.some(Boolean), during: whileUp() };
    await p.screen(shot);
  }) : null;
  return { clipped, pasted, title, ...seen };
}

const mains = (answer) => Boolean(answer.title) && answer.inRenderer === false;
const detail = (answer) => `clip ${answer.clipped}, paste ${answer.pasted}, box ${JSON.stringify(answer.title)}, its words in the renderer ${answer.inRenderer}`;

async function copies(ctx, studio, roam, dirs) {
  const { say } = ctx;
  const source = join(dirs.studio, NAMES.copy);
  const first = join(dirs.drop, NAMES.copy);
  const again = join(dirs.drop, NAMES.again);
  const one = await paste(ctx, { from: studio, name: NAMES.copy, letter: "c", fromAnchor: ANCHOR, to: roam, onto: DROP, shot: "machines-copy-box" });
  const landed = await settled(() => bytes(first) === BODIES.copy);
  say("machine-copy-box-is-mains", mains(one), detail(one));
  say("machine-copy-lands-on-the-other-machine", Boolean(landed) && bytes(source) === BODIES.copy, `${first} ${JSON.stringify(bytes(first))}, source ${JSON.stringify(bytes(source))}`);
  const two = await paste(ctx, { from: studio, name: NAMES.copy, letter: "c", fromAnchor: ANCHOR, to: roam, onto: DROP, shot: "machines-copy-box-2" });
  const second = await settled(() => bytes(again) === BODIES.copy);
  say("machine-copy-again-lands-as-a-copy-never-over", mains(two) && Boolean(second) && bytes(first) === BODIES.copy, `${detail(two)}; ${NAMES.again} ${JSON.stringify(bytes(again))}, first ${JSON.stringify(bytes(first))}`);
}

async function cut(ctx, move) {
  const { say } = ctx;
  const up = () => ({ source: existsSync(move.source), target: existsSync(move.target) });
  const answer = await paste(ctx, { ...move.paste, letter: "x", whileUp: up });
  const moved = await settled(() => bytes(move.target) === move.body && !existsSync(move.source));
  say(`${move.check}-box-is-mains`, mains(answer), detail(answer));
  say(`${move.check}-source-stays-while-asked`, answer.during?.source === true && answer.during?.target === false, `while the box was up ${JSON.stringify(answer.during)}`);
  say(`${move.check}-moves-verified-then-deletes-the-source`, Boolean(moved), `target ${JSON.stringify(bytes(move.target))}, source left ${existsSync(move.source)}`);
}

// Roam's Inbox in its own frame; null when the folder or its tree is not shown.
async function openInbox(ctx, dirs) {
  const { p, fr, box, say } = ctx;
  const roamId = (await p.api("GET", "/api/systems"))?.body?.systems?.find((s) => s.label === "Roam")?.id;
  if (!roamId) return say("roam-folder-shown", false, "no machine labelled Roam"), null;
  await box.rested();
  const frame = await pickFolder(ctx, roamId, "Roam", INBOX);
  const listed = frame ? await until(() => fr.evaluate(frame, rows), (l) => l?.includes(`${DROP}/`) && l.includes(NAMES.back), 15_000) : null;
  say("roam-folder-shown", Boolean(listed), `rows ${JSON.stringify(listed)} for ${dirs.inbox}`);
  return listed ? { frame, iframe: machineIframe(roamId) } : null;
}

function seed(dirs) {
  mkdirSync(dirs.drop, { recursive: true });
  chmodSync(dirs.inbox, 0o755);
  chmodSync(dirs.drop, 0o755);
  writeFileSync(join(dirs.inbox, NAMES.back), BODIES.back);
  writeFileSync(join(dirs.studio, NAMES.copy), BODIES.copy);
  writeFileSync(join(dirs.studio, NAMES.cut), BODIES.cut);
}

async function clipSteps(ctx) {
  const { fr, fx, say, p } = ctx;
  const dirs = { studio: fx.root, inbox: join(PASSWD_HOME, INBOX), drop: join(PASSWD_HOME, INBOX, DROP) };
  seed(dirs);
  const studio = { frame: ctx.tree, iframe: ctx.treeIframe };
  const shown = await until(() => fr.evaluate(studio.frame, rows), (l) => l?.includes(NAMES.copy) && l.includes(NAMES.cut), 15_000);
  if (!shown) return say("studio-lists-the-clip-files", false, `rows ${JSON.stringify(await fr.evaluate(studio.frame, rows))}`);
  const roam = await openInbox(ctx, dirs);
  if (!roam) return;
  await seen(ctx, "before", { studio, roam });
  await copies(ctx, studio, roam, dirs);
  await cut(ctx, { check: "machine-cut", body: BODIES.cut, source: join(dirs.studio, NAMES.cut), target: join(dirs.drop, NAMES.cut),
    paste: { from: studio, name: NAMES.cut, fromAnchor: ANCHOR, to: roam, onto: DROP, shot: "machines-cut-box" } });
  await cut(ctx, { check: "machine-cut-back", body: BODIES.back, source: join(dirs.inbox, NAMES.back), target: join(dirs.studio, ANCHOR, NAMES.back),
    paste: { from: roam, name: NAMES.back, fromAnchor: DROP, to: studio, onto: ANCHOR, shot: "machines-cut-back-box" } });
  await dragSteps(ctx, studio, roam, { ...dirs, anchor: ANCHOR, dropRow: DROP });
  await computerDragSteps(ctx, roam, { ...dirs, dropRow: DROP });
  const left = [...temps(dirs.studio), ...temps(dirs.inbox)];
  say("machine-paste-leaves-no-temp", left.length === 0, `temps ${JSON.stringify(left)}`);
  await p.shot("machines-after-clip");
}

export async function stepsClip(ctx) {
  if (!ctx.tree) return ctx.say("clip-steps", false, "no folder tree from step d");
  const closed = (await ctx.p.evaluate(otherSections)) ?? [];
  await toggleSections(ctx.p, closed);
  try { await clipSteps(ctx); } finally { await toggleSections(ctx.p, closed); }
}
