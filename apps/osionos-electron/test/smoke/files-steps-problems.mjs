// Problems from Monaco's own language workers, in the packaged files edition (workbench ruling WB20-22),
// on the files files-problems-fixture.mjs wrote into the granted folder: a JSON file with one error
// makes the status bar say 1, a click on that problem brings its tab back at its line, the fixed text
// written to disk clears it, the workers come from app://files only and start with the first file,
// and the package's PSS stays inside amendment 1's ship budget: ten TS tabs with the TS service
// unregistered (WB53), and ten JSON tabs 150 s after the last switch, past the JSON worker's 2-minute
// idle stop (WB54). The TS tabs start no TS worker.
// Caveat: "first open" is timed from the press on the tree row to the editor drawn in the new frame,
// and to the status bar's count, by polling every 250 ms (until()), on Linux under xvfb: it is not
// the Mac's number and it is up to 250 ms late. A worker is seen through Target.setAutoAttach on each
// files frame this driver attached; a frame that came and went between two polls is never seen.
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { report } from "./smoke-cdp.mjs";
import { until } from "./machines-page.mjs";
import { FILES_PAGE, treeRow } from "./machines-frames.mjs";
import { drawRow } from "./machines-tree.mjs";
import { DISK_ROOT } from "./files-disk-fixture.mjs";
import { BROKEN_JSON, BROKEN_LINE, FIXED_TEXT, JSON_FILES, TS_FILES } from "./files-problems-fixture.mjs";

const IFRAME = `document.querySelector('section[aria-label="This computer"] iframe')`;
// Amendment 1 (workbench ruling): WB53 and WB54 both hold the package at 850 MiB PSS.
const SHIP_BUDGET_MIB = 850;
// Monaco 0.56 stops a JSON worker 2 min after its last request, checked every 30 s (json/workerManager.js).
const JSON_IDLE_MS = 150_000;
const RETURN_MIB = 60;
const rowOf = (name) => `${treeRow(name)}?.querySelector("div")`;
const chip = (count) => `document.querySelector(${JSON.stringify(`button[aria-label="${count} problems"]`)})`;
// Every pane's active tab: the menus steps leave an Open to the Side pane in front of this one.
const activeTab = `[...document.querySelectorAll("[data-tab-id][data-active]")].map((t) => t.getAttribute("title")).join(" | ") || null`;
// A Problems row: a button whose last span reads "line:col" (IdeProblemsPanel).
const problemRow = `[...document.querySelectorAll("button[title]")].find((b) => /^\\d+:\\d+$/.test(b.lastElementChild?.textContent.trim() ?? ""))`;
const showsFile = (name) => `Boolean(document.querySelector(".monaco-editor") && document.querySelector(${JSON.stringify(`span[title="${name}"]`)}))`;
const workerUrl = /^(app:\/\/files\/|blob:app:\/\/files\/)/;
const fileUrl = /^(app:\/\/files\/|blob:|data:)/;

const settle = () => new Promise((resolve) => setTimeout(resolve, 5000));
// The smoke's own method (report(): Pss summed from /proc/*/smaps_rollup); the table goes to the log.
function pss(label) {
  const table = report(label);
  console.log(table);
  return Number(/PACKAGE TOTAL\s+PSS\s+([\d.]+)/.exec(table)?.[1] || Infinity);
}
// A budget reading: garbage collected in the page and every files frame first, then the 5 s settle.
// Without it the same ten TS tabs read 832 and 891 MiB on two runs, the difference being garbage
// the next GC returns (the tree-only baseline moved 658 → 707 MiB with them, 2026-12-14).
// Caveat: a forced GC reads below what a user's idle app holds until V8 collects on its own.
async function collected(ctx, label) {
  await ctx.c.send("HeapProfiler.collectGarbage");
  for (const frame of await ctx.fr.live()) await frame.session.send("HeapProfiler.collectGarbage").catch(() => undefined);
  await settle();
  return pss(label);
}

// Each files frame reports the workers it starts (and has started) as Target.attachedToTarget.
async function watchWorkers(frames) {
  for (const frame of frames) {
    if (frame.watched) continue;
    frame.watched = true;
    const params = { autoAttach: true, waitForDebuggerOnStart: false };
    await frame.session.send("Target.setAutoAttach", { ...params, flatten: true }).catch(() => frame.session.send("Target.setAutoAttach", { ...params, flatten: false }));
  }
}
const attached = (fr) => fr.events().filter((e) => e.method === "Target.attachedToTarget" && /worker/.test(e.params?.targetInfo?.type ?? ""));
const workers = (fr) => attached(fr).map((e) => e.params.targetInfo.url);
// The disk steps leave save-me.txt open, so Monaco's own editor worker may run; a language worker
// (json, ts, css, html) is the one WB20 keeps off until a file of that language opens.
const languageWorkers = (fr) => workers(fr).filter((url) => !/editor\.worker/.test(url));
// Caveat: a worker counts as alive until its frame reports it detached; a frame closed first never does.
function aliveWorkers(fr) {
  const gone = new Set(fr.events().filter((e) => e.method === "Target.detachedFromTarget").map((e) => e.params?.sessionId));
  return attached(fr).filter((e) => !gone.has(e.params.sessionId)).map((e) => e.params.targetInfo.url);
}

// A press on the tree row, then the pane frame drawing `name`; ms from the press, or null.
async function openFile(ctx, name) {
  const { fr, tree } = ctx;
  const started = Date.now();
  const pressed = (await drawRow(fr, tree, rowOf(name))) && await fr.press(tree, IFRAME, rowOf(name));
  const pane = pressed && await fr.find((u, f) => u.startsWith(FILES_PAGE) && f.id !== tree.id, showsFile(name), 20_000);
  if (pane) await watchWorkers(await fr.live());
  return { pane, ms: pane ? Date.now() - started : null, started };
}

async function countAndReveal(ctx) {
  const { p, fr, say, info } = ctx;
  await watchWorkers(await fr.live());
  const before = languageWorkers(fr);
  ctx.memory = [["tree only", await collected(ctx, "files edition, tree only, no file open (WB21 baseline)")]];
  say("wb20-no-language-worker-before-the-first-file", before.length === 0, `${before.length} language workers before the first JSON or TS file: ${JSON.stringify(before)}`);
  const json = await openFile(ctx, BROKEN_JSON);
  const one = json.pane && await until(() => p.evaluate(`Boolean(${chip(1)})`), Boolean, 20_000);
  const firstMarkerMs = one ? Date.now() - json.started : null;
  say("wb-problems-json-error-counts-one", one === true, `status bar ${await p.evaluate(`[...document.querySelectorAll('button[aria-label$=" problems"]')].map((b) => b.getAttribute("aria-label"))`)}`);
  info("wb20-first-open-linux", `${BROKEN_JSON}: editor drawn ${json.ms} ms, first problem counted ${firstMarkerMs} ms after the press (Linux, xvfb, packaged)`);
  const ts = await openFile(ctx, TS_FILES[0]);
  info("wb20-first-open-linux-ts", `${TS_FILES[0]}: editor drawn ${ts.ms} ms after the press (first TS model)`);
  ctx.memory.push(["json + 1 TS tab", await collected(ctx, "files edition, broken.json and ts-01.ts open (WB21)")]);
  const jsonBehind = await until(() => p.evaluate(activeTab), (t) => t?.includes(TS_FILES[0]), 8000);
  const openedDock = await p.press(chip(1));
  const row = openedDock && await until(() => p.evaluate(`(${problemRow})?.innerText ?? null`), Boolean, 8000);
  const clicked = row && await p.press(problemRow);
  const back = clicked && await until(() => p.evaluate(activeTab), (t) => t?.includes(BROKEN_JSON), 8000);
  const atLine = json.pane && await until(() => fr.evaluate(json.pane, "document.body.innerText"), (t) => t?.includes(`Ln ${BROKEN_LINE},`), 8000);
  say("wb-problems-click-opens-the-tab-at-its-line", Boolean(back?.includes(BROKEN_JSON) && atLine?.includes(`Ln ${BROKEN_LINE},`)), `behind ${JSON.stringify(jsonBehind)}, dock ${openedDock}, row ${JSON.stringify(row)}, active ${JSON.stringify(back)}, status ${JSON.stringify(/Ln \d+, Col \d+/.exec(atLine ?? "")?.[0] ?? null)}`);
  await p.shot("problems-revealed");
  writeFileSync(join(DISK_ROOT, BROKEN_JSON), FIXED_TEXT);
  const cleared = await until(() => p.evaluate(`Boolean(${chip(0)})`), Boolean, 15_000);
  say("wb-problems-fix-clears-the-count", cleared === true, `after the fixed text on disk: ${await p.evaluate(`[...document.querySelectorAll('button[aria-label$=" problems"]')].map((b) => b.getAttribute("aria-label"))`)}`);
}

// WB21: ten TS tabs open (TS_FILES[0] already is), then the package's PSS, the smoke's own method.
async function tenTabs(ctx) {
  const { p, fr, say, info } = ctx;
  const timings = [];
  for (const name of TS_FILES.slice(1)) timings.push(`${name} ${(await openFile(ctx, name)).ms}`);
  const tabs = await p.evaluate(`[...document.querySelectorAll("[data-tab-id]")].map((t) => t.getAttribute("title")).filter((t) => t?.endsWith(".ts"))`);
  const live = (await fr.live()).length;
  const total = await collected(ctx, "files edition, 10 TS tabs open, TS unregistered (WB53)");
  ctx.memory.push(["10 TS tabs", total]);
  info("wb21-open-times", timings.join(", "));
  say("wb21-ten-ts-tabs-open", tabs?.length === TS_FILES.length, `${tabs?.length} TS tabs, ${live} app://files frames live`);
  const tsWorkers = workers(fr).filter((url) => /ts\.worker/.test(url));
  say("wb53-ts-tabs-start-no-ts-worker", tsWorkers.length === 0, `${tsWorkers.length} TS workers: ${JSON.stringify(tsWorkers.slice(0, 3))}`);
  say("wb53-ten-ts-tabs-within-850-mib", total <= SHIP_BUDGET_MIB, `${total} MiB PSS, budget ${SHIP_BUDGET_MIB} (GC, 5 s settle)`);
}

// WB54: ten JSON tabs, then PSS 150 s after the last switch, once every JSON worker has idled out.
async function tenJsonTabs(ctx) {
  const { fr, say, info } = ctx;
  let last = Date.now();
  for (const name of JSON_FILES) if ((await openFile(ctx, name)).pane) last = Date.now();
  const live = (await fr.live()).length;
  const busy = aliveWorkers(fr).filter((url) => /json\.worker/.test(url)).length;
  await new Promise((resolve) => setTimeout(resolve, Math.max(0, JSON_IDLE_MS - (Date.now() - last))));
  const total = await collected(ctx, "files edition, 10 JSON tabs, 150 s after the last switch (WB54)");
  ctx.memory.push(["10 JSON tabs +150 s", total]);
  const idle = aliveWorkers(fr).filter((url) => /json\.worker/.test(url)).length;
  info("wb54-json-workers", `${busy} JSON workers alive after the last switch, ${idle} at 150 s, ${live} app://files frames live`);
  say("wb54-ten-json-tabs-150-s-within-850-mib", total <= SHIP_BUDGET_MIB, `${total} MiB PSS, budget ${SHIP_BUDGET_MIB} (GC, 5 s settle)`);
}

// The tabs this file opened close again, so the smoke's later checks (ram-budget) see the app as
// it was. Closed frames' memory comes back late, not never: after a GC, three open/close rounds read
// 866, 647, 654 MiB (no growth), and ram-budget read 663 or 854 MiB on GC timing alone (2026-12-14).
// So it collects until PSS is within RETURN_MIB of the tree-only baseline, at most six times.
// Caveat: a frame leak smaller than RETURN_MIB passes unseen; the INFO line keeps each reading.
async function collectUntilBack(ctx) {
  const readings = [];
  for (let round = 0; round < 6; round++) {
    readings.push(await collected(ctx, `files edition, the problems tabs closed, GC ${round + 1} (WB21)`));
    if (readings.at(-1) <= ctx.memory[0][1] + RETURN_MIB) break;
  }
  return readings;
}

async function closeTabs(ctx, names) {
  const { p, info } = ctx;
  for (const name of names) {
    const title = await p.evaluate(`[...document.querySelectorAll("[data-tab-id]")].map((t) => t.getAttribute("title")).find((t) => t?.includes(${JSON.stringify(name)})) ?? null`);
    if (title) await p.press(`document.querySelector(${JSON.stringify(`button[aria-label="Close ${title}"]`)})`);
  }
  await settle();
  const left = await p.evaluate(`[...document.querySelectorAll("[data-tab-id]")].map((t) => t.getAttribute("title"))`);
  const after = pss("files edition, the problems tabs closed again (WB21)");
  const readings = await collectUntilBack(ctx);
  info("wb21-memory-after-closing", `${after} MiB, then ${readings.join(", ")} MiB after each GC (baseline ${ctx.memory[0][1]}), tabs left ${JSON.stringify(left)}`);
}

// WB22 (and WB18's "no request off app://files"): what the files frames loaded and started.
function wb22(ctx) {
  const { fr, say } = ctx;
  const started = workers(fr);
  const off = started.filter((url) => !workerUrl.test(url));
  say("wb22-workers-from-app-files-only", started.length > 0 && off.length === 0, `${started.length} workers, ${off.length} off app://files: ${JSON.stringify([...new Set(started)].slice(0, 6))}`);
  const requests = fr.events().filter((e) => e.method === "Network.requestWillBeSent").map((e) => e.params.request.url);
  const away = requests.filter((url) => !fileUrl.test(url));
  say("wb18-files-frames-request-nothing-off-app-files", away.length === 0, `${requests.length} requests, off: ${JSON.stringify(away.slice(0, 5))}`);
}

export async function stepsProblems(ctx) {
  if (!ctx.tree) return ctx.say("wb-problems-steps", false, "no tree frame of this computer");
  await countAndReveal(ctx);
  await tenTabs(ctx);
  wb22(ctx);
  await closeTabs(ctx, [BROKEN_JSON, ...TS_FILES]);
  await tenJsonTabs(ctx);
  await closeTabs(ctx, JSON_FILES);
  ctx.info("wb21-memory-steps", ctx.memory.map(([label, mib]) => `${label} ${mib} MiB`).join(", "));
}
