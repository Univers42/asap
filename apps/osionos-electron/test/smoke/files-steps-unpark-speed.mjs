// WB50, speed on unpark (workbench ruling), run by mac-files-memory.mjs on a packaged Mac test copy:
// a 2,000-line .ts with one type error is hidden behind another tab of its pane until its worker
// parks, then shown again, 20 times. Each show must keep the same frame (no reload), its longest
// main-thread task must stay within 50 ms, and its problem must read fresh again within 1500 ms p50
// and 3000 ms p95.
// Caveat: "fresh" is the dock row without its "not re-checked" mark, polled every 50 ms from the
// press, so a time is up to one poll and one CDP round trip late. Long tasks are the frames' own
// PerformanceObserver "longtask" entries (50 ms and over), so a task under 50 ms reads as 0.
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { until } from "./machines-page.mjs";
import { TS_FILES } from "./files-problems-fixture.mjs";
import { activeTab, aliveIn, chip, openFile, problemRow, sleep } from "./files-problems-probe.mjs";
import { turnTsProblemsOn } from "./files-steps-problems.mjs";

export const LONG_TS = "wb-long.ts";
const LINES = 2000;
const UNPARKS = 20;
const PARK_AFTER_MS = 30_000;
const P50_MS = 1500;
const P95_MS = 3000;
const LONG_TASK_MS = 50;
const TS_WORKER = /ts\.worker/;
const STALE = `document.body.innerText.includes("not re-checked")`;
const tab = (name) => `[...document.querySelectorAll("[data-tab-id]")].find((t) => t.getAttribute("title")?.includes(${JSON.stringify(name)}))`;
const WATCH_LONG_TASKS = `(() => { window.__wb50Long = 0; new PerformanceObserver((list) => { for (const e of list.getEntries()) window.__wb50Long = Math.max(window.__wb50Long, e.duration); }).observe({ type: "longtask" }); return true; })()`;

// 1,999 typed lines the checker must walk, then the one error on the last line.
export function writeLongTs(root) {
  const lines = Array.from({ length: LINES - 1 }, (_, n) => `export const value${n}: { id: number; name: string } = { id: ${n}, name: "row ${n}" };`);
  lines.push(`export const wrong: number = "two thousand";`);
  writeFileSync(join(root, LONG_TS), `${lines.join("\n")}\n`);
}

const nearestRank = (sorted, q) => sorted[Math.max(0, Math.ceil(q * sorted.length) - 1)];

async function show(ctx, name) {
  await ctx.p.press(tab(name));
  return until(() => ctx.p.evaluate(activeTab), (t) => t?.includes(name), 8000);
}

// ms from the press until the dock shows the one problem without its stale mark, or null.
async function freshAfterShow(ctx, started) {
  const { p } = ctx;
  while (Date.now() - started < 15_000) {
    const state = await p.evaluate(`(() => { if (!(${problemRow})) document.querySelector('button[aria-label$=" problems"]')?.click(); return { one: Boolean(${chip(1)}), stale: ${STALE} }; })()`).catch(() => null);
    if (state?.one && !state.stale) return Date.now() - started;
    await sleep(50);
  }
  return null;
}

async function unparkOnce(ctx, frame, token) {
  const { fr, p } = ctx;
  await show(ctx, TS_FILES[0]);
  await sleep(PARK_AFTER_MS + 1000);
  const parked = await until(async () => aliveIn(frame, TS_WORKER), (n) => n === 0, 5000) === 0;
  await fr.evaluate(frame, WATCH_LONG_TASKS);
  await p.evaluate(WATCH_LONG_TASKS);
  const started = Date.now();
  await p.press(tab(LONG_TS));
  const freshMs = await freshAfterShow(ctx, started);
  await sleep(500);
  const sameFrame = await fr.evaluate(frame, "window.__wb50Token").catch(() => null) === token;
  const longest = Math.max(await fr.evaluate(frame, "window.__wb50Long").catch(() => Infinity), await p.evaluate("window.__wb50Long"));
  return { parked, freshMs, sameFrame, longest };
}

export async function stepsUnparkSpeed(ctx) {
  await turnTsProblemsOn(ctx);
  const { p, say, info } = ctx;
  const first = await openFile(ctx, TS_FILES[0]);
  const long = await openFile(ctx, LONG_TS);
  const counted = long.pane && await until(() => p.evaluate(`Boolean(${chip(1)})`), Boolean, 30_000);
  if (!first.pane || !counted) await ctx.p.shot("wb50-not-measured").catch(() => null);
  if (!first.pane || !counted) return say("wb50-unpark-speed", false, `FAIL to measure: ${TS_FILES[0]} ${first.pane ? "drew" : "never drew"}, ${LONG_TS} ${long.pane ? "drew, its problem never counted" : "never drew"}`);
  const token = `wb50-${Date.now()}`;
  await ctx.fr.evaluate(long.pane, `window.__wb50Token = ${JSON.stringify(token)}`);
  const runs = [];
  for (let n = 0; n < UNPARKS; n++) runs.push(await unparkOnce(ctx, long.pane, token));
  const times = runs.map((r) => r.freshMs ?? Infinity).sort((a, b) => a - b);
  const p50 = nearestRank(times, 0.5);
  const p95 = nearestRank(times, 0.95);
  const longest = Math.max(...runs.map((r) => r.longest));
  info("wb50-unparks", runs.map((r, n) => `${n + 1}:${r.parked ? "parked" : "NOT-parked"} ${r.freshMs} ms long ${Math.round(r.longest)} ${r.sameFrame ? "same" : "RELOADED"}`).join(", "));
  say("wb50-every-show-was-a-parked-frame", runs.every((r) => r.parked), `${runs.filter((r) => r.parked).length}/${UNPARKS} shows found the worker parked`);
  say("wb50-unpark-keeps-the-frame", runs.every((r) => r.sameFrame), `${runs.filter((r) => r.sameFrame).length}/${UNPARKS} shows kept the frame's token`);
  say("wb50-longest-task-on-show-within-50-ms", longest <= LONG_TASK_MS, `${Math.round(longest)} ms, budget ${LONG_TASK_MS} (0 = no task of 50 ms or more)`);
  say("wb50-fresh-markers-p50-within-1500-ms", p50 <= P50_MS, `p50 ${p50} ms over ${UNPARKS} unparks of a ${LINES}-line .ts`);
  say("wb50-fresh-markers-p95-within-3000-ms", p95 <= P95_MS, `p95 ${p95} ms, every time ${JSON.stringify(times)}`);
}
