// What the Problems smokes (files-steps-problems.mjs, files-steps-park.mjs) read off the packaged
// files edition: the status bar's count, the dock's rows, a file opened from the tree, the language
// workers each files frame started, and the package's PSS after a 5 s settle (plus an INFO GC reading).
// Caveat: a worker is seen through Target.setAutoAttach on each files frame this driver attached; a
// frame that came and went between two polls is never seen, and a worker counts as alive until its
// frame reports it detached, so a closed frame's workers stay "alive" (count live frames only).
import { report } from "./smoke-cdp.mjs";
import { FILES_PAGE, treeRow } from "./machines-frames.mjs";
import { until } from "./machines-page.mjs";

const IFRAME = `document.querySelector('section[aria-label="This computer"] iframe')`;
const rowOf = (name) => `${treeRow(name)}?.querySelector("div")`;
const showsFile = (name) => `Boolean(document.querySelector(".monaco-editor") && document.querySelector(${JSON.stringify(`span[title="${name}"]`)}))`;
export const chip = (count) => `document.querySelector(${JSON.stringify(`button[aria-label="${count} problems"]`)})`;
// Every pane's active tab: the menus steps leave an Open to the Side pane in front of this one.
export const activeTab = `[...document.querySelectorAll("[data-tab-id][data-active]")].map((t) => t.getAttribute("title")).join(" | ") || null`;
// A Problems row: a button whose last span reads "line:col" (IdeProblemsPanel).
export const problemRow = `[...document.querySelectorAll("button[title]")].find((b) => /^\\d+:\\d+$/.test(b.lastElementChild?.textContent.trim() ?? ""))`;
export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
export const settle = () => sleep(5000);

// The smoke's own method (report(): Pss summed from /proc/*/smaps_rollup); the table goes to the log.
export function pss(label) {
  const table = report(label);
  console.log(table);
  return Number(/PACKAGE TOTAL\s+PSS\s+([\d.]+)/.exec(table)?.[1] || Infinity);
}
// A budget reading: 5 s settle with no forced GC (WB74: the product releases garbage itself).
// SMOKE_INFO_GC=1 adds a second reading after a forced GC, for diagnosis only: that GC also lowers
// every later reading, so a budget run leaves it off and `gc` reads "off".
// Caveat: without a forced GC, V8's collection timing adds run-to-run variance to `mib`.
export async function collected(ctx, label) {
  await settle();
  const mib = pss(label);
  if (process.env.SMOKE_INFO_GC !== "1") return { mib, gc: "off" };
  await ctx.c.send("HeapProfiler.collectGarbage");
  for (const frame of await ctx.fr.live()) await frame.session.send("HeapProfiler.collectGarbage").catch(() => undefined);
  const gc = pss(`${label} (after GC)`);
  return { mib, gc };
}

// Each files frame reports the workers it starts (and has started) as Target.attachedToTarget.
export async function watchWorkers(frames) {
  for (const frame of frames) {
    const params = { autoAttach: true, waitForDebuggerOnStart: false };
    await frame.session.send("Target.setAutoAttach", { ...params, flatten: true }).catch(() => frame.session.send("Target.setAutoAttach", { ...params, flatten: false }));
  }
}
// One entry per worker session: setAutoAttach is sent again after each open, so a worker already
// attached is not counted twice if the frame reports it again.
function attachedIn(events) {
  const sessions = new Map();
  for (const e of events) {
    if (e.method === "Target.attachedToTarget" && /worker/.test(e.params?.targetInfo?.type ?? "")) sessions.set(e.params.sessionId, e.params.targetInfo.url);
  }
  return sessions;
}
export const workers = (fr) => [...attachedIn(fr.events()).values()];
// The disk steps leave save-me.txt open, so Monaco's own editor worker may run; a language worker
// (json, ts, css, html) is the one WB20 keeps off until a file of that language opens.
export const languageWorkers = (fr) => workers(fr).filter((url) => !/editor\.worker/.test(url));
// The `kind` workers (a url pattern) one frame started, and those it has not seen detach.
export const startedIn = (frame, kind) => [...attachedIn(frame.session.events).values()].filter((url) => kind.test(url)).length;
export function aliveIn(frame, kind) {
  const gone = new Set(frame.session.events.filter((e) => e.method === "Target.detachedFromTarget").map((e) => e.params?.sessionId));
  return [...attachedIn(frame.session.events)].filter(([id, url]) => kind.test(url) && !gone.has(id)).length;
}
export const paneFrames = async (ctx) => (await ctx.fr.live()).filter((frame) => frame.id !== ctx.tree.id);
export const aliveInPanes = async (ctx, kind) => (await paneFrames(ctx)).reduce((sum, frame) => sum + aliveIn(frame, kind), 0);

// The tree mounts only the rows in view (ExplorerVirtualList), so a row below the fold of the
// section is not in the frame's DOM and no scrollIntoView can reach it: this pages the tree's
// scroller half a view per poll, wrapping to the top once, until the row mounts.
const revealRow = (fr, tree, name) => until(() => fr.evaluate(tree, `(() => {
  if (${treeRow(name)}) return true;
  let box = document.querySelector("[role=tree]");
  while (box && !(box.scrollHeight > box.clientHeight && /auto|scroll/.test(getComputedStyle(box).overflowY))) box = box.parentElement;
  const view = box || document.scrollingElement;
  view.scrollTop = view.scrollTop + view.clientHeight >= view.scrollHeight - 1 ? 0 : view.scrollTop + view.clientHeight / 2;
  return false;
})()`), Boolean, 8_000);

// A press on the tree row, then the pane frame drawing `name`; ms from the press, or null.
export async function openFile(ctx, name) {
  const { fr, tree } = ctx;
  await revealRow(fr, tree, name);
  const started = Date.now();
  const pressed = await fr.press(tree, IFRAME, rowOf(name));
  const pane = pressed && await fr.find((u, f) => u.startsWith(FILES_PAGE) && f.id !== tree.id, showsFile(name), 20_000);
  if (pane) await watchWorkers(await fr.live());
  return { pane, ms: pane ? Date.now() - started : null, started };
}
