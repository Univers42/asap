// The files smoke's TS memory budgets (groot workbench ruling, Amendments 2 and 3) and the judge of a
// paired batch: unit and develop runs alternated in one window (WB60), judged on medians (WB59, WB71).
// One run's smoke asserts what one run can see; WB69 and the medians need the batch, so they live here.
//   node memory-medians.mjs paired <measures.txt>   the 5-column table and the WB verdicts, exit 1 on FAIL
//   node memory-medians.mjs dev-b0 <measures.txt>   develop's B0 median so far, for FILES_DEV_B0_MIB
// measures.txt holds one "<unit|dev>-<n> rc=<n> wb60-memory-measures — B0=… …" line per run.
// Caveat: a median of 5 is still 5 samples; a host that was busy during a run shows only in the
// driver's overlap log, so read that before trusting the table.
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

export const TS1_DELTA_MIB = 130;
export const TEN_DELTA_MIB = 200;
export const OVER_DEV_TREE_MIB = 200;
export const B10_HARD_STOP_MIB = 1000;
export const PER_PARKED_MIB = 30;
export const MIN_PARKED = 3;
const B0_PAIR_MIB = 15;
const DEV_B0_CEILING_MIB = 770;
const SPREAD_MIB = 40;
const RUNS = 5;
export const KEYS = ["B0", "B1", "B10", "dTS1", "d10", "X", "parked"];

const tenth = (n) => Math.round(n * 10) / 10;
const shown = (n) => (Number.isFinite(n) ? String(n) : "–");

export function median(values) {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

// null when the line carries no measures; a value printed as null reads as NaN, never as 0.
export function measuresOf(line) {
  if (!line?.includes("wb60-memory-measures")) return null;
  return Object.fromEntries(KEYS.map((k) => [k, Number(new RegExp(`\\b${k}=(-?[\\d.]+)`).exec(line)?.[1])]));
}

// Median and spread of each value over the runs that measured it.
export function stats(runs) {
  return Object.fromEntries(KEYS.map((k) => {
    const values = runs.map((run) => run[k]).filter(Number.isFinite);
    return [k, values.length ? { median: tenth(median(values)), spread: tenth(Math.max(...values) - Math.min(...values)), max: Math.max(...values), min: Math.min(...values), n: values.length } : null];
  }));
}

function parseBatch(lines) {
  const runs = lines.map((line) => ({ label: /^(unit|dev)-\d+/.exec(line)?.[0], m: measuresOf(line) })).filter((r) => r.label && r.m);
  const side = (name) => runs.filter((r) => r.label.startsWith(`${name}-`)).sort((a, b) => Number(a.label.split("-")[1]) - Number(b.label.split("-")[1]));
  return { unit: side("unit"), dev: side("dev") };
}

function table(unit, dev, u, d) {
  const cell = (s) => (s ? `${shown(s.median)} (${shown(s.spread)})` : "–");
  const rows = KEYS.map((k) => `| ${k} | ${[...unit, ...dev].map((r) => shown(r.m[k])).join(" | ")} | ${cell(u[k])} | ${cell(d[k])} |`);
  return [`| value | ${[...unit, ...dev].map((r) => r.label).join(" | ")} | unit median (spread) | develop median (spread) |`, `|${" --- |".repeat(unit.length + dev.length + 3)}`, ...rows];
}

function verdicts(unit, dev, u, d) {
  const lines = [];
  const say = (name, pass, detail) => lines.push(`${pass ? "PASS" : "FAIL"} ${name} — ${detail}`);
  const wide = KEYS.filter((k) => k !== "parked" && u[k]?.spread > SPREAD_MIB);
  say("wb71-five-paired-runs", unit.length >= RUNS && dev.length >= RUNS, `${Math.min(unit.length, dev.length)} of ${RUNS} paired runs${wide.length ? `; unit spread > ${SPREAD_MIB} on ${wide.join(", ")}` : ""}`);
  if (!u.B10 || !d.B0) return say("wb59-both-sides-measured", false, `${unit.length} unit and ${dev.length} develop runs printed measures`), lines;
  say("wb72-develop-tree-at-most-770", d.B0.median <= DEV_B0_CEILING_MIB, `develop B0 median ${d.B0.median}${d.B0.median > DEV_B0_CEILING_MIB ? ` > ${DEV_B0_CEILING_MIB}: resolve WB67 before any re-base` : ` ≤ ${DEV_B0_CEILING_MIB}`}`);
  say("wb60-tree-within-15-of-develops", Math.abs(u.B0.median - d.B0.median) <= B0_PAIR_MIB, `unit B0 ${u.B0.median}, develop B0 ${d.B0.median}, |Δ| ${tenth(Math.abs(u.B0.median - d.B0.median))} (≤ ${B0_PAIR_MIB})`);
  say("wb61-one-ts-tab-within-130", u.dTS1?.median <= TS1_DELTA_MIB, `ΔTS1 median ${u.dTS1?.median} (≤ ${TS1_DELTA_MIB})`);
  say("wb62-ten-ts-tabs-within-200-of-the-tree", u.d10?.median <= TEN_DELTA_MIB, `Δ10 median ${u.d10?.median} (≤ ${TEN_DELTA_MIB})`);
  say("wb63-per-parked-frame-within-30", u.X?.median <= PER_PARKED_MIB && u.parked?.min >= MIN_PARKED, `X median ${u.X?.median} (≤ ${PER_PARKED_MIB}), fewest parked ${u.parked?.min} (≥ ${MIN_PARKED})`);
  say("wb69-ten-ts-tabs-within-200-of-develops-tree", u.B10.median <= d.B0.median + OVER_DEV_TREE_MIB, `B10 median ${u.B10.median} ≤ ${d.B0.median} + ${OVER_DEV_TREE_MIB} = ${tenth(d.B0.median + OVER_DEV_TREE_MIB)}`);
  say("wb70-ten-ts-tabs-hard-stop-1000", u.B10.max <= B10_HARD_STOP_MIB, `B10 median ${u.B10.median}, highest run ${u.B10.max} (≤ ${B10_HARD_STOP_MIB})`);
  return lines;
}

export function judgePaired(measureLines) {
  const { unit, dev } = parseBatch(measureLines);
  const u = stats(unit.map((r) => r.m));
  const d = stats(dev.map((r) => r.m));
  const lines = [...table(unit, dev, u, d), ...verdicts(unit, dev, u, d)];
  return { lines, failed: lines.some((l) => l.startsWith("FAIL")), devB0: d.B0?.median ?? null };
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isMain) {
  const [mode, file] = process.argv.slice(2);
  if ((mode !== "paired" && mode !== "dev-b0") || !file) {
    console.error("usage: memory-medians.mjs paired|dev-b0 <measures.txt>");
    process.exit(2);
  }
  const result = judgePaired(readFileSync(file, "utf8").split("\n"));
  if (mode === "dev-b0") console.log(result.devB0 ?? "");
  else {
    console.log(result.lines.join("\n"));
    process.exit(result.failed ? 1 : 0);
  }
}
