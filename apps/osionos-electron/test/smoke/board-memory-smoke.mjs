// The files edition holding SMOKE_ROWS pages, with a board at the scene limit opened BOARD_OPENS
// times (groot ruling embedded-brain-board, LF2 and LG1), run by `native-smoke.sh board-memory`.
// It judges the board's own cost, not the app's total: at 20 000 pages the package is over the
// 800 MiB budget before any board opens (824 MiB in `native-smoke.sh rows`, 2026-12-16).
//   first open: the package's PSS with the board open the first time, less the baseline
//   steady: the median with the board open, less the median just after it closed (opens 3 on)
//   engine memory: how far the page's wasm memory grows between the second open and the last
//     when nobody asks for a collection in between. The engine frees a closed board's scene only
//     when the collector finalizes its wrapper (Univers42/draw-engine#11), and wasm memory never
//     shrinks: what a large board took is kept for the next board until the app restarts.
// Caveat: one run on one machine; the ruling asks for two that both pass. PSS moves by about
// 60 MiB between runs of this container, more on a busy machine: the 1-minute load is printed.
// The baseline was still falling when it was read: in both runs of 2026-12-16 four readings were
// 732 to 735 MiB and the fifth 636 to 639, so against the last reading the first open costs about
// 150 MiB, not the 43 to 60 the median gives.
// The pages are database rows written before the app starts (rows-bench.mjs), not pages typed in.
// The second-open reading uses Runtime.queryObjects, which collects garbage itself: growth is
// counted from a collected heap, the unfavourable baseline.
import { readFileSync, writeFileSync } from "node:fs";
import { cdp, pageTarget, report, sleep } from "./smoke-cdp.mjs";

const OUT = process.env.SMOKE_OUT || "/out";
const ROWS = Number(process.env.SMOKE_ROWS);
const OPENS = Number(process.env.BOARD_OPENS || 40);
const GROWTH_MIB = 32;
const FIRST_OPEN_MIB = 150;
const STEADY_MIB = 60;
const CADENCE_MS = 2500;
const SCENE_BYTES = 2 * 1024 * 1024 - 8192;
const NAME = "Big board";
const verdicts = [];
const verdict = (ok, name, evidence) => verdicts.push(`${ok ? "PASS" : "FAIL"} ${name} — ${evidence}`);

const c = cdp((await pageTarget()).webSocketDebuggerUrl);
await c.ready;
await c.send("Runtime.enable");
const evaluate = async (expression) => (await c.send("Runtime.evaluate", { awaitPromise: true, returnByValue: true, expression })).result?.result?.value;
const until = async (expression, tries = 150) => {
  for (let i = 0; i < tries; i++) { if (await evaluate(expression)) return true; await sleep(200); }
  return false;
};

let listed = null;
for (let i = 0; i < 120 && !(listed?.count >= ROWS); i++) {
  await sleep(1000);
  listed = await evaluate(`(async () => {
    const token = Object.values(localStorage).join(" ").match(/osionos_v1\\.[\\w-]+\\.[\\w-]+/)?.[0];
    if (!token) return { count: 0 };
    const headers = { authorization: "Bearer " + token };
    const workspaceId = (await (await fetch("/api/workspaces", { headers })).json())[0]?._id;
    const pages = await (await fetch("/api/pages/all?workspaceId=" + workspaceId, { headers })).json();
    return { count: Array.isArray(pages) ? pages.length : 0, token, workspaceId };
  })()`);
}
verdict(listed?.count >= ROWS, "pages-listed", `${listed?.count} of ${ROWS}`);
await sleep(5000);

const made = await evaluate(`(async () => {
  const app = { authorization: "Bearer " + ${JSON.stringify(listed?.token)}, "content-type": "application/json" };
  const mint = await (await fetch("/api/whiteboard/token", { method: "POST", headers: app, body: "{}" })).json();
  const headers = { authorization: "Bearer " + mint.token, "content-type": "application/json" };
  const boards = "/api/whiteboard/v1/boards", query = "?workspaceId=" + ${JSON.stringify(listed?.workspaceId)};
  const created = await (await fetch(boards + query, { method: "POST", headers, body: JSON.stringify({ title: ${JSON.stringify(NAME)} }) })).json();
  const rectangle = { type: "rectangle", width: 180, height: 110, angle: 0, strokeColor: "#1e1e1e", backgroundColor: "transparent", fillStyle: "solid", strokeWidth: 2, strokeStyle: "solid", roughness: 1, opacity: 100, roundness: null, seed: 1, version: 1, versionNonce: 1, updated: 1, isDeleted: false };
  const each = JSON.stringify({ ...rectangle, id: "big00000000", x: 17380, y: 13860 }).length + 1;
  const count = Math.floor(${SCENE_BYTES} / each);
  const elements = Array.from({ length: count }, (_, i) => ({ ...rectangle, id: "big" + String(i).padStart(8, "0"), x: (i % 80) * 220, y: Math.floor(i / 80) * 140 }));
  const body = JSON.stringify({ type: "osidraw", version: 1, elements });
  const fresh = await fetch(boards + "/" + created.slug + query, { headers });
  const put = await fetch(boards + "/" + created.slug + query, { method: "PUT", headers: { ...headers, "if-match": fresh.headers.get("etag") }, body });
  return { elements: count, bytes: body.length, put: put.status };
})()`);
verdict(made?.put === 200 && made.bytes > SCENE_BYTES * 0.9, "board-at-scene-limit", `${made?.elements} rectangles, ${made?.bytes} bytes, saved with ${made?.put}`);

const RAIL = `(async () => {
  const named = () => document.querySelector('[aria-label="Whiteboard"]');
  if (!named()) {
    [...document.querySelectorAll('nav[aria-label="Activity rail"] button')].find((node) => /^More/.test(node.getAttribute("aria-label") ?? ""))?.click();
    await new Promise((resolve) => setTimeout(resolve, 400));
  }
  named()?.click();
})()`;
const HOST = `document.querySelector('[data-testid="whiteboard-inprocess"]')`;
const CARD = `(() => { const card = [...document.querySelectorAll('[data-testid="whiteboard-gallery"] li > button')].find((node) => node.textContent.includes(${JSON.stringify(NAME)})); card?.click(); return Boolean(card); })()`;
const packagePss = () => Number(/PACKAGE TOTAL\s+PSS\s+([\d.]+)/.exec(report("board memory"))?.[1] || Infinity);
const median = (values) => { const sorted = [...values].sort((a, b) => a - b); return sorted.length ? sorted[Math.floor(sorted.length / 2)] : NaN; };
const wasmMemories = async () => {
  const prototype = (await c.send("Runtime.evaluate", { expression: "WebAssembly.Memory.prototype" })).result.result.objectId;
  const all = (await c.send("Runtime.queryObjects", { prototypeObjectId: prototype })).result.objects.objectId;
  const count = (await c.send("Runtime.callFunctionOn", { objectId: all, returnByValue: true, functionDeclaration: "function () { return this.length; }" })).result.result.value;
  return { all, count };
};
const wasmBytes = async (memories) => (await c.send("Runtime.callFunctionOn", { objectId: memories, returnByValue: true, functionDeclaration: "function () { return this.reduce((sum, memory) => sum + memory.buffer.byteLength, 0); }" })).result.result.value;

// The baseline: collected, settled after the 2 MB save, then the median of five readings.
// Without the collections it read 876 MiB of mostly garbage and the first open came out 75 MiB
// "cheaper" than no board at all; collected is the unfavourable baseline for the board.
for (let pass = 0; pass < 3; pass++) { await c.send("HeapProfiler.collectGarbage"); await sleep(300); }
await sleep(10000);
const settled = [];
for (let reading = 0; reading < 5; reading++) { settled.push(packagePss()); await sleep(CADENCE_MS); }
const baseline = median(settled);
const whileOpen = [], afterClose = [];
let opens = 0, memories = null, atSecond = null;
for (let open = 1; open <= OPENS; open++) {
  await evaluate(RAIL);
  if (!(await until(CARD)) || !(await until(`Boolean(${HOST}?.shadowRoot?.querySelector("canvas"))`))) break;
  await sleep(CADENCE_MS);
  whileOpen.push(packagePss());
  await evaluate(`document.querySelector('button[aria-label="Close ${NAME}"]')?.click()`);
  if (!(await until(`!${HOST}`))) break;
  await sleep(CADENCE_MS);
  afterClose.push(packagePss());
  opens = open;
  if (open === 2) {
    memories = await wasmMemories();
    atSecond = await wasmBytes(memories.all);
  }
}
verdict(opens === OPENS, "board-opened", `${opens} of ${OPENS} opens and closes`);
// The last reading comes before the count is taken again: counting collects garbage.
const atLast = memories ? await wasmBytes(memories.all) : NaN;
const countAtLast = memories ? (await wasmMemories()).count : NaN;
const grown = (atLast - atSecond) / 1048576;
verdict(grown <= GROWTH_MIB && countAtLast === memories?.count, "engine-memory-growth", `${grown.toFixed(1)} MiB from open 2 (${atSecond} bytes) to open ${opens} (${atLast} bytes), no collection asked for; limit ${GROWTH_MIB}; wasm memories ${memories?.count} then ${countAtLast}${countAtLast === memories?.count ? "" : ": a memory came or went, so the growth is unread"}`);
const firstOpen = whileOpen[0] - baseline;
const steady = median(whileOpen.slice(2)) - median(afterClose.slice(2));
verdict(firstOpen <= FIRST_OPEN_MIB, "board-first-open-cost", `${firstOpen.toFixed(1)} MiB over a baseline of ${baseline} MiB (${settled.join(" ")}); limit ${FIRST_OPEN_MIB}`);
verdict(steady <= STEADY_MIB, "board-steady-cost", `${steady.toFixed(1)} MiB: median ${median(whileOpen.slice(2))} open, ${median(afterClose.slice(2))} just closed, opens 3 to ${opens}; limit ${STEADY_MIB}`);
verdicts.push(`INFO board-memory-absolutes — ${listed?.count} pages; baseline ${baseline} MiB, peak with the board open ${Math.max(...whileOpen, 0)} MiB, kept after closing ${(median(afterClose.slice(2)) - baseline).toFixed(1)} MiB; 1-minute load ${readFileSync("/proc/loadavg", "utf8").split(" ")[0]}`);
verdicts.push(`INFO board-memory-series — open: ${whileOpen.map((mib) => Math.round(mib)).join(" ")}; closed: ${afterClose.map((mib) => Math.round(mib)).join(" ")}`);

const summary = [...verdicts, report(`files edition, ${ROWS} pages, after ${opens} opens of the ${NAME}`)].join("\n");
writeFileSync(`${OUT}/board-memory-summary.txt`, summary);
console.log(summary);
c.close();
process.exit(verdicts.some((line) => line.startsWith("FAIL")) ? 1 : 0);
