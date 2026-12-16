// Parking a hidden TS file frame's worker, in the packaged files edition (workbench amendment 1,
// WB46–WB49): a TS tab hidden 29 s has 0 worker restarts, hidden 31 s it has none, its one problem stays
// counted and marked "not re-checked" while parked and is checked again once shown, and ten
// park/unpark rounds log no error in any files frame.
// Caveat: a worker counts as alive until its frame reports it detached (Target.detachedFromTarget);
// the 29/31 s edges are the host's 30 s timer plus up to the poll's 250 ms, under xvfb. "Hidden"
// is a switch to another tab of the same pane, the case PaneView keeps mounted (KEPT_TABS_PER_PANE).
// A round parks after validation has finished; a park in the middle of a check is not forced here.
import { until } from "./machines-page.mjs";
import { BROKEN_TS, TS_FILES } from "./files-problems-fixture.mjs";
import { activeTab, aliveIn, chip, openFile, problemRow, sleep, startedIn } from "./files-problems-probe.mjs";

const PARK_AFTER_MS = 30_000;
const ROUNDS = 10;
const tab = (name) => `[...document.querySelectorAll("[data-tab-id]")].find((t) => t.getAttribute("title")?.includes(${JSON.stringify(name)}))`;
const STALE = `document.body.innerText.includes("not re-checked")`;
const TS_WORKER = /ts\.worker/;
const tsStarts = (frame) => startedIn(frame, TS_WORKER);
const tsAlive = (frame) => aliveIn(frame, TS_WORKER);
const errorsIn = (fr) => fr.events().filter((e) => e.method === "Runtime.exceptionThrown" || (e.method === "Runtime.consoleAPICalled" && e.params?.type === "error"));

async function show(ctx, name) {
  await ctx.p.press(tab(name));
  return until(() => ctx.p.evaluate(activeTab), (t) => t?.includes(name), 8000);
}

// The problem and its stale mark as the dock shows them; the dock is opened if a switch closed it.
async function dockState(ctx) {
  const { p } = ctx;
  if (!(await p.evaluate(`Boolean(${problemRow})`))) await p.press(`document.querySelector('button[aria-label$=" problems"]')`);
  await until(() => p.evaluate(`Boolean(${problemRow})`), Boolean, 5000);
  return p.evaluate(`({ one: Boolean(${chip(1)}), stale: ${STALE} })`);
}

// WB47 (29 s hidden is not parked) then WB46-WB48 (31 s hidden is parked, its problem kept stale).
async function parkOnce(ctx, frame, other) {
  const { say } = ctx;
  const startsShown = tsStarts(frame);
  await show(ctx, other);
  await sleep(PARK_AFTER_MS - 1000);
  await show(ctx, BROKEN_TS);
  await sleep(2000);
  say("wb47-hidden-29-s-no-restart", tsStarts(frame) === startsShown, `TS workers started ${startsShown} → ${tsStarts(frame)}, alive ${tsAlive(frame)}`);
  const before = await dockState(ctx);
  await show(ctx, other);
  await sleep(PARK_AFTER_MS + 1000);
  // WB74 stops the TS worker 2 s after its check, so a stopped worker no longer says the frame
  // parked: the park's own mark is the kept problem turning stale, waited on as long as the
  // worker's stop was before WB74.
  const at = await until(() => dockState(ctx), (s) => s?.stale, 5000);
  const alive = tsAlive(frame);
  say("wb47-hidden-31-s-parks", Boolean(at?.stale) && alive === 0, `${BROKEN_TS}'s problem ${at?.stale ? "marked" : "not marked"} not re-checked, ${alive} TS workers alive in its frame after 31 s hidden`);
  say("wb46-parked-frame-has-no-ts-worker", alive === 0, `CDP: ${alive} ts.worker targets alive of ${tsStarts(frame)} started`);
  await sleep(3000);
  const later = await dockState(ctx);
  say("wb48-parked-problem-kept-and-stale", before?.one && !before.stale && at?.one && at.stale && later?.one && later.stale, `before ${JSON.stringify(before)}, at park ${JSON.stringify(at)}, 3 s later ${JSON.stringify(later)}`);
  await show(ctx, BROKEN_TS);
  const fresh = await until(() => dockState(ctx), (s) => s?.one && !s.stale, 15_000);
  say("wb48-shown-again-is-checked-fresh", Boolean(fresh?.one && !fresh.stale), `${JSON.stringify(fresh)}, TS workers alive ${tsAlive(frame)}`);
}

// WB49: ROUNDS switches between the two tabs, each held past the park delay, so every round parks
// the hidden frame and the next one wakes it; no files frame logs an error meanwhile.
async function rounds(ctx, frames) {
  const { fr, say } = ctx;
  const errorsBefore = errorsIn(fr).length;
  const startsBefore = frames.map(tsStarts);
  const names = [TS_FILES.at(-1), BROKEN_TS];
  for (let round = 0; round < ROUNDS + 1; round++) {
    await show(ctx, names[round % 2]);
    await sleep(PARK_AFTER_MS + 1000);
  }
  await show(ctx, BROKEN_TS);
  const restarts = frames.reduce((sum, frame, index) => sum + tsStarts(frame) - startsBefore[index], 0);
  const errors = errorsIn(fr).slice(errorsBefore);
  say("wb49-park-rounds-log-no-error", restarts >= ROUNDS && errors.length === 0, `${restarts} worker restarts over ${ROUNDS + 1} switches held ${PARK_AFTER_MS / 1000 + 1} s, ${errors.length} errors${errors.length ? `: ${JSON.stringify(errors.slice(0, 2).map((e) => e.params?.exceptionDetails?.exception?.description ?? e.params?.args?.[0]?.value))}` : ""}`);
}

export async function stepsPark(ctx) {
  const { p, say } = ctx;
  const broken = await openFile(ctx, BROKEN_TS);
  const counted = broken.pane && await until(() => p.evaluate(`Boolean(${chip(1)})`), Boolean, 20_000);
  if (!counted) return say("wb48-ts-problem-counted", false, `${BROKEN_TS} ${broken.pane ? "drew, its problem never counted" : "never drew"}`);
  const other = await ctx.fr.find((u, f) => f.id !== ctx.tree.id && f.id !== broken.pane.id && u.startsWith("app://files/"), `Boolean(document.querySelector(${JSON.stringify(`span[title="${TS_FILES.at(-1)}"]`)}))`, 8000);
  await parkOnce(ctx, broken.pane, TS_FILES.at(-1));
  await rounds(ctx, other ? [broken.pane, other] : [broken.pane]);
}
