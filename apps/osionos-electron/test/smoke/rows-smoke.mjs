// The files edition holding a database of SMOKE_ROWS row pages (groot ruling
// asap-local-rows-ruling-2026-12-09, RW8), run by `native-smoke.sh rows`: native-entry.sh wrote
// the rows (rows-bench.mjs --write) before Electron started. This driver waits until the signed-in
// app has listed every row, then sums the whole package's PSS with the renderer loaded.
// Caveat: "listed" is the app's own /api/pages/all answer counted from inside the page, not the
// rows a database view draws; PSS is read at rest, not as a peak.
import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { cdp, pageTarget, report, sleep } from "./smoke-cdp.mjs";

const OUT = process.env.SMOKE_OUT || "/out";
const ROWS = Number(process.env.SMOKE_ROWS);
const BUDGET = Number(process.env.NATIVE_SMOKE_BUDGET_MIB || 800);
const verdicts = [];
const verdict = (ok, name, evidence) => verdicts.push(`${ok ? "PASS" : "FAIL"} ${name} — ${evidence}`);

const started = Date.now();
const c = cdp((await pageTarget()).webSocketDebuggerUrl);
await c.ready;
await c.send("Runtime.enable");
const evaluate = async (expression) => (await c.send("Runtime.evaluate", { awaitPromise: true, returnByValue: true, expression })).result?.result?.value;

let listed = null;
for (let i = 0; i < 120 && !(listed?.count >= ROWS); i++) {
  await sleep(1000);
  listed = await evaluate(`(async () => {
    const token = Object.values(localStorage).join(" ").match(/osionos_v1\\.[\\w-]+\\.[\\w-]+/)?.[0];
    if (!token) return { count: 0, why: "no session yet" };
    const h = { authorization: "Bearer " + token };
    const ws = (await (await fetch("/api/workspaces", { headers: h })).json())[0]?._id;
    const s = performance.now();
    const pages = await (await fetch("/api/pages/all?workspaceId=" + ws, { headers: h })).json();
    return { count: Array.isArray(pages) ? pages.filter((p) => p.databaseId === "db1").length : 0, ms: Math.round(performance.now() - s) };
  })()`);
}
verdict(listed?.count === ROWS, "rows-listed", `${listed?.count} of ${ROWS} in ${(Date.now() - started) / 1000} s after attach; last list ${listed?.ms} ms`);
await sleep(5000); // the renderer's own hydration of the pages it fetched
// The sidebar tree mounts only the lines in view: before, 5 000 rows mounted 55 006 elements.
const dom = await evaluate(`({ lines: document.querySelectorAll('[aria-label="Workspace files"] [role="treeitem"]').length, all: document.getElementsByTagName("*").length })`);
verdict(dom?.lines > 0 && dom.lines <= 200, "tree-virtualized", `${dom?.lines} tree lines mounted, ${dom?.all} elements in the page`);
// Budget readings take no forced GC (WB74: the product releases garbage itself). 5 s after the list
// main (which served /api/pages/all) and the renderer (this loop's parses, the app's hydration)
// still hold garbage: 801 to 819 MiB at 20 000 rows, 593 MiB after a 30 s rest, 591 to 593 after
// forced GC (asap #291, 2026-12-16). So the 5 s reading is INFO and the budget judges the rested
// one. A forced-GC reading comes last, INFO for diagnosis only (it lowers any later one).
// Caveat: a host too busy to give V8 idle time can still read garbage after the rest (over-reports).
const pssOf = (mem) => Number(/PACKAGE TOTAL\s+PSS\s+([\d.]+)/.exec(mem)?.[1] || Infinity);
const early = report(`files edition, ${ROWS} rows, 5 s after the list`);
await sleep(30000);
const mem = report(`files edition, ${ROWS} rows, after a 30 s rest with no forced GC`);
for (let pass = 0; pass < 3; pass++) { await c.send("HeapProfiler.collectGarbage"); await sleep(300); }
const forced = report(`files edition, ${ROWS} rows, after three forced collections (INFO)`);
verdicts.push(`INFO ram-5s-after-list — ${pssOf(early)} MiB`, `INFO ram-after-forced-gc — ${pssOf(forced)} MiB`);
verdict(pssOf(mem) <= BUDGET, "ram-budget", `${pssOf(mem)} MiB at ${ROWS} rows after a 30 s rest`);

const summary = [...verdicts, early, mem, forced].join("\n");
writeFileSync(`${OUT}/rows-summary.txt`, summary);
console.log(summary);
c.close();
execFileSync("sh", ["-c", "kill -TERM $(pgrep -f 'electron/dist/electron' | head -1) 2>/dev/null || true"]);
process.exit(verdicts.some((v) => v.startsWith("FAIL")) ? 1 : 0);
