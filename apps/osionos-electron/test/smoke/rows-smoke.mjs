// The files edition holding a database of SMOKE_ROWS row pages (groot ruling
// asap-local-rows-ruling-2026-12-09, RW8), run by `native-smoke.sh rows`: native-entry.sh wrote
// the rows (rows-bench.mjs --write) before Electron started. This driver waits until the signed-in
// app has listed every row, then sums the whole package's PSS with the renderer loaded.
// Caveat: "listed" is the app's own /api/pages/all answer counted from inside the page, not the
// rows a database view draws; PSS is read once, after the list, not as a peak.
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
const mem = report(`files edition, ${ROWS} rows`);
const total = Number(/PACKAGE TOTAL\s+PSS\s+([\d.]+)/.exec(mem)?.[1] || Infinity);
verdict(total <= BUDGET, "ram-budget", `${total} MiB at ${ROWS} rows`);

const summary = [...verdicts, mem].join("\n");
writeFileSync(`${OUT}/rows-summary.txt`, summary);
console.log(summary);
c.close();
execFileSync("sh", ["-c", "kill -TERM $(pgrep -f 'electron/dist/electron' | head -1) 2>/dev/null || true"]);
process.exit(verdicts.some((v) => v.startsWith("FAIL")) ? 1 : 0);
