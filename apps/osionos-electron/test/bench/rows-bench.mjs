// The files edition's store at database scale (groot ruling asap-local-rows-ruling-2026-12-09,
// RW6/RW7/RW11): N row pages written by the app's codec, then cold open, warm list(), get(),
// tasks() and RSS, with the folder watcher attached as the app attaches it.
//   node test/bench/rows-bench.mjs [N=100000] [work dir under /mnt/storage or $TMPDIR]
// Caveat: one process on one disk; Windows and macOS stat costs differ (RW6 records Windows
// separately). The slowest call stands in for the longest main-process block (every store call
// is synchronous); monitorEventLoopDelay's max is printed beside it.
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { monitorEventLoopDelay } from "node:perf_hooks";
import { setTimeout as sleep } from "node:timers/promises";

const native = new URL("../../native/", import.meta.url);
const codec = await import(new URL(".generated/omdCodec.mjs", native));

// The rows are written by a child process, so its garbage is not in the store's RSS.
if (process.argv[2] === "--write") { writeRows(process.argv[3], Number(process.argv[4])); process.exit(0); }
const N = Number(process.argv[2] || 100_000);
const { openWorkspace } = await import(new URL("pageFiles.mjs", native));
const { watchWorkspace } = await import(new URL("workspaceWatch.mjs", native));
const root = mkdtempSync(join(process.argv[3] || tmpdir(), "rows-bench-"));
if (spawnSync(process.execPath, [fileURLToPath(import.meta.url), "--write", root, String(N)], { stdio: "inherit" }).status !== 0) throw new Error("writing the rows failed");

function writeRows(root, N) {
  const db = join(root, "Inventory");
  for (let i = 0; i < N; i++) {
    const dir = join(db, `rows ${i % 100}`);
    if (i < 100) mkdirSync(dir, { recursive: true });
    const page = { _id: `row-${i}`, title: `row ${i}`, databaseId: "db1",
      properties: [{ key: "status", label: "Status", value: i % 3 ? "todo" : "done" }, { key: "n", label: "N", value: i }],
      content: [{ id: "b1", type: "paragraph", content: `row ${i} notes` }, { id: "t1", type: "to_do", content: `check ${i}`, checked: i % 2 === 0 }] };
    writeFileSync(join(dir, `row ${i}.omd`), codec.pageToFile(page));
  }
}
await sleep(2100); // past the 2 s racy-clean window, as a folder opened after its last edit

const quantile = (xs, q) => [...xs].sort((a, b) => a - b)[Math.min(xs.length - 1, Math.floor(q * xs.length))];
const timed = (fn) => { const s = performance.now(); const value = fn(); return { ms: performance.now() - s, value }; };
const loop = monitorEventLoopDelay({ resolution: 10 });
loop.enable();
const slowest = [];

const cold = timed(() => { const ws = openWorkspace({ root, workspaceId: "w", ownerId: "o", codec, trash: async () => {} }); ws.reconcile(); return ws; });
const ws = cold.value;
slowest.push(cold.ms);
// RW4/RW7: the backstop pass over an unchanged folder stats every file and reads none.
const statPass = [0, 1, 2].map(() => timed(() => ws.reconcile()).ms);
slowest.push(Math.max(...statPass));
const watcher = watchWorkspace({ root, store: ws, onChange: () => {}, onError: () => {} });
await sleep(300);

const runs = (count, fn) => { const ms = []; return (async () => { for (let i = 0; i < count; i++) { ms.push(timed(fn).ms); await sleep(1); } slowest.push(Math.max(...ms)); return ms; })(); };
const list = await runs(7, () => ws.list().length);
const get = await runs(40, () => ws.get(`row-${Math.floor(Math.random() * N)}`));
const tasks = await runs(5, () => ws.tasks().length);
const rows = ws.list().filter((p) => p.databaseId === "db1").length;
watcher.close();
loop.disable();

const f = (x) => x.toFixed(0);
console.log(JSON.stringify({
  n: N, rowsListed: rows,
  coldOpenMs: f(cold.ms),
  statPassMs: { p50: f(quantile(statPass, 0.5)) },
  listMs: { p50: f(quantile(list, 0.5)), p95: f(quantile(list, 0.95)) },
  getMs: { p50: f(quantile(get, 0.5)), p95: f(quantile(get, 0.95)) },
  tasksMs: { p50: f(quantile(tasks, 0.5)) },
  rssMiB: f(process.memoryUsage().rss / 1048576),
  longestCallMs: f(Math.max(...slowest)),
  eventLoopMaxMs: f(loop.max / 1e6),
}));
rmSync(root, { recursive: true, force: true });
