// Two row drags inside "This computer"'s own frame, made with the real X pointer (groot ruling
// machines-writes MW86-MW89): a file dropped onto a folder row, then a nested file dropped onto the
// tree's empty space, which lifts it to the root. X takes a pointer grab for each drag and blurs the
// window, so the frame disarms mid-drag; the drop must still land (MW86). Both run in the Other
// root with Local and Repo folded: Local's rows overflow its share of the frame, so a row measured
// there scrolls the other one out from under the pointer, and with Repo open Other's share ends
// at its last row, so no empty space shows below them. Each drag
// prints its trace: the frame's blur and focus, its arm, its visibility, and the claim's answer.
// Caveat: the arm, the gate's visibility and the claim are read through React's private fiber
// fields (the props carrying the ledger and the Explorer context's drags); a React upgrade that
// renames them reads "unknown"/no claim line, never a pass (the verdict is the disk move).
// "visible" is this step's own IntersectionObserver v2 on the element the gate observes; "gate" is
// the last value the gate handed the ledger, absent where the build has no such call (develop
// before MW86). "added" counts every node put anywhere in the frame since the trace started, a
// tooltip as much as a row, so it bounds an insertion rather than naming one. A move slower than 8 s
// reads FAIL.
import { existsSync } from "node:fs";
import { join } from "node:path";
import { until } from "./machines-page.mjs";
import { treeRow } from "./machines-frames.mjs";
import { pointerDrag } from "./machines-tree.mjs";
import { DISK, OTHER, OTHER_ROOT } from "./files-disk-fixture.mjs";
import { IFRAME } from "./files-steps-disk.mjs";

const rowOf = (name) => `${treeRow(name)}?.querySelector("div")`;
const here = (...parts) => existsSync(join(OTHER_ROOT, ...parts));
const fold = (root, open) => `(() => { const b = [...document.querySelectorAll('button[aria-expanded="${!open}"]')].find((n) => n.innerText.trim().startsWith(${JSON.stringify(root)})); b?.click(); return b ? "clicked" : "none"; })()`;

// Installed once per frame; LOG_START empties the log before each drag.
export const TRACE_RECORDER = (row) => `(() => {
  const fiberOf = (n) => { const k = Object.keys(n ?? {}).find((key) => key.startsWith("__reactFiber$")); return k ? n[k] : null; };
  const fiberUp = (node, pick) => { for (let f = fiberOf(node); f; f = f.return) { if (pick(f.memoizedProps)) return f; } return null; };
  const start = ${row};
  const owner = fiberUp(start, (props) => props?.ledger?.isArmed);
  const ledger = owner?.memoizedProps.ledger ?? null;
  const drags = fiberUp(start, (props) => props?.value?.host?.drags)?.memoizedProps.value.host.drags ?? null;
  let view = owner?.return ?? null;
  while (view && !(view.stateNode instanceof Element)) view = view.return;
  const at = () => Math.round(performance.now() - (window.__sfT0 ?? 0));
  // Where the row sits and how far each scroll area above it is scrolled: a row that moves with the
  // same layout place was scrolled; one whose layout place moved had something put above it.
  const place = () => {
    const node = ${row};
    if (!node?.isConnected) return {};
    const scroll = [];
    for (let n = node.parentElement; n; n = n.parentElement) if (n.scrollHeight > n.clientHeight) scroll.push(Math.round(n.scrollTop));
    return { top: Math.round(node.getBoundingClientRect().top), scroll, added: window.__sfAdded };
  };
  const note = (type, extra = {}) => window.__sf?.push({ type, at: at(), armed: ledger ? ledger.isArmed() : "unknown", visible: window.__sfVisible, gate: window.__sfGate, ...place(), ...extra });
  if (drags && !drags.__sfWrapped) {
    const claim = drags.claim.bind(drags);
    drags.claim = (value) => { const answer = claim(value); note("claim", { answer }); return answer; };
    drags.__sfWrapped = true;
  }
  if (ledger?.setVisible && !ledger.__sfWrapped) {
    const setVisible = ledger.setVisible.bind(ledger);
    ledger.setVisible = (next) => { window.__sfGate = next; note("gate-visible"); return setVisible(next); };
    ledger.__sfWrapped = true;
  }
  const found = { ledger: Boolean(ledger), drags: Boolean(drags), view: Boolean(view) };
  if (window.__sfInstalled) return found;
  window.__sfInstalled = true;
  window.__sfVisible = "unknown";
  try {
    new IntersectionObserver((seen) => { for (const e of seen) { window.__sfVisible = e.isVisible; note("visible"); } }, { trackVisibility: true, delay: 100 }).observe(view.stateNode);
  } catch (error) { window.__sfVisible = "no observer: " + error; }
  window.__sfAdded = 0;
  new MutationObserver((seen) => { for (const m of seen) window.__sfAdded += m.addedNodes.length; }).observe(document.body, { childList: true, subtree: true });
  // Names what scrolls during a drag, and which call asked for it: a scroll with no "by" was the
  // browser's own (or a scrollTop write); one with "by" came from that call in the app.
  const label = (n) => (n === document ? "document" : (n.tagName ?? "") + "." + String(n.className ?? "").slice(0, 30));
  window.addEventListener("scroll", (e) => (window.__sf?.length ?? 99) < 40 && note("scroll", { who: label(e.target) + "@" + Math.round(e.target.scrollTop ?? scrollY) }), true);
  for (const [proto, name] of [[Element.prototype, "scrollIntoView"], [Element.prototype, "scrollTo"], [HTMLElement.prototype, "focus"]]) {
    const call = proto[name];
    proto[name] = function (...args) { note(name, { who: label(this), by: (new Error().stack ?? "").split("\\n").slice(2, 4).map((l) => l.trim().replace(/\\(.*\\//, "(")).join(" < ") }); return call.apply(this, args); };
  }
  for (const type of ["blur", "focus"]) window.addEventListener(type, () => note(type));
  document.addEventListener("visibilitychange", () => note("visibilitychange", { state: document.visibilityState }));
  window.addEventListener("pointerdown", (e) => note("pointerdown", { trusted: e.isTrusted }), true);
  window.addEventListener("dragstart", (e) => note("dragstart", { trusted: e.isTrusted }), true);
  window.addEventListener("drop", (e) => note("drop", { trusted: e.isTrusted }), true);
  window.addEventListener("drop", (e) => note("drop-handled", { taken: e.defaultPrevented }));
  window.addEventListener("dragend", (e) => note("dragend", { effect: e.dataTransfer?.dropEffect }), true);
  return found;
})()`;
export const TRACE_START = "(() => { window.__sf = []; window.__sfT0 = performance.now(); window.__sfAdded = 0; return true; })()";
export const TRACE_LOG = "JSON.stringify(window.__sf ?? [])";
const FIELDS = ["trusted", "armed", "visible", "gate", "answer", "taken", "effect", "state", "top", "scroll", "added", "who", "by"];
export const brief = (log) => log.map((e) => [`${e.at}ms ${e.type}`, ...FIELDS.filter((k) => e[k] !== undefined).map((k) => `${k}=${JSON.stringify(e[k])}`)].join(" ")).join("; ");

// A point in the empty space below the last row of `name`'s own scroll area, or null with no room.
const spaceBelow = (ctx, name) => ctx.fr.pointIn(ctx.tree, IFRAME, `(() => {
  const area = (${treeRow(name)})?.closest("[data-workspace-explorer-scroll]");
  if (!area) return null;
  const box = area.getBoundingClientRect();
  const rows = [...area.querySelectorAll("[role=treeitem]")];
  const bottom = rows.length ? rows.at(-1).getBoundingClientRect().bottom : box.top;
  return box.bottom - bottom >= 24 ? { x: box.x + Math.min(60, box.width / 2), y: (bottom + box.bottom) / 2 } : null;
})()`);

async function traced(ctx, label, drag) {
  const { fr, tree, info } = ctx;
  const found = await fr.evaluate(tree, TRACE_RECORDER(treeRow(OTHER.tray)));
  await fr.evaluate(tree, TRACE_START);
  const outcome = await drag();
  const log = JSON.parse(await fr.evaluate(tree, TRACE_LOG));
  info(`${label}-trace`, `found ${JSON.stringify(found)}; ${brief(log)}`);
  return outcome;
}

// Onto a folder row: onto-tray.txt lands inside tray/.
async function ontoRow(ctx) {
  const { fr, tree, say } = ctx;
  const moved = await traced(ctx, "same-frame-drag-onto-row", async () => {
    const from = await fr.at(tree, IFRAME, rowOf(OTHER.ontoTray));
    const to = from && await fr.at(tree, IFRAME, rowOf(OTHER.tray));
    if (!from || !to) return "rows not found";
    const retarget = () => fr.at(tree, IFRAME, rowOf(OTHER.tray)).catch(() => null);
    await pointerDrag(ctx, from, to, { retarget });
    return await until(() => Promise.resolve(here(OTHER.tray, OTHER.ontoTray) && !here(OTHER.ontoTray)), Boolean, 8000) ? "moved" : "not moved";
  });
  say("same-frame-pointer-drag-onto-a-row-lands", moved === "moved", `${OTHER.ontoTray} into ${OTHER.tray}/: ${moved}`);
}

// Onto the tree's empty space: tray/raise-me.txt rises to the root.
async function ontoRoot(ctx) {
  const { fr, tree, say } = ctx;
  if (!(await fr.evaluate(tree, `Boolean(${treeRow(OTHER.raiseMe)})`))) await fr.press(tree, IFRAME, rowOf(OTHER.tray));
  const listed = await until(() => fr.evaluate(tree, `Boolean(${treeRow(OTHER.raiseMe)})`), Boolean, 5000);
  const moved = await traced(ctx, "same-frame-drag-onto-root-space", async () => {
    const from = listed ? await fr.at(tree, IFRAME, rowOf(OTHER.raiseMe)) : null;
    const to = from && await spaceBelow(ctx, OTHER.raiseMe);
    if (!from || !to) return `no ${from ? "empty space under the rows" : `${OTHER.raiseMe} row`}`;
    await pointerDrag(ctx, from, to);
    return await until(() => Promise.resolve(here(OTHER.raiseMe) && !here(OTHER.tray, OTHER.raiseMe)), Boolean, 8000) ? "moved" : "not moved";
  });
  say("same-frame-pointer-drag-onto-root-space-lands", moved === "moved", `${OTHER.tray}/${OTHER.raiseMe} to the root: ${moved}`);
}

export async function stepsSameFrame(ctx) {
  const { fr, tree, info } = ctx;
  await ctx.box.pace();
  ctx.box.settle();
  info("same-frame-fold-local", String(await fr.evaluate(tree, fold("Local", false))));
  info("same-frame-fold-repo", String(await fr.evaluate(tree, fold("Repo", false))));
  // The Run steps' Build root, when already added, takes the room the root-space drop needs too.
  info("same-frame-fold-build", String(await fr.evaluate(tree, fold("Build", false))));
  await until(() => fr.evaluate(tree, `Boolean(${treeRow(OTHER.tray)}) && !${treeRow(DISK.save)}`), Boolean, 5000);
  await ontoRow(ctx);
  await ontoRoot(ctx);
  await ctx.p.shot("this-computer-after-same-frame-drags");
  info("same-frame-unfold-repo", String(await fr.evaluate(tree, fold("Repo", true))));
  info("same-frame-unfold-build", String(await fr.evaluate(tree, fold("Build", true))));
  info("same-frame-unfold-local", String(await fr.evaluate(tree, fold("Local", true))));
  await until(() => fr.evaluate(tree, `Boolean(${treeRow(DISK.save)})`), Boolean, 5000);
  // Local comes back scrolled to its end; the later steps' rows scroll "nearest" from the top, and
  // from the end they would land under Local's sticky toolbar.
  await fr.evaluate(tree, `(() => { const a = (${treeRow(DISK.save)})?.closest("[data-workspace-explorer-scroll]"); if (a) a.scrollTop = 0; return Boolean(a); })()`);
  ctx.say("same-frame-drags-ask-no-box", ctx.box.quiet(), ctx.box.quiet() ? "both drags opened no box" : "a window opened during a same-frame drag");
}
