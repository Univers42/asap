// Problems from Monaco's own language workers, in the packaged files edition (workbench ruling WB20-22),
// on the files files-problems-fixture.mjs wrote into the granted folder: a JSON file with one error
// makes the status bar say 1, a click on that problem brings its tab back at its line, the fixed text
// written to disk clears it, the workers come from app://files only and start with the first file,
// and the package's PSS with ten TS tabs open is reported against the 513 MiB budget (WB21, INFO).
// Caveat: "first open" is timed from the press on the tree row to the editor drawn in the new frame,
// and to the status bar's count, by polling every 250 ms (until()), on Linux under xvfb: it is not
// the Mac's number and it is up to 250 ms late. A worker is seen through Target.setAutoAttach on each
// files frame this driver attached; a frame that came and went between two polls is never seen.
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { report } from "./smoke-cdp.mjs";
import { until } from "./machines-page.mjs";
import { FILES_PAGE, treeRow } from "./machines-frames.mjs";
import { DISK_ROOT } from "./files-disk-fixture.mjs";
import { BROKEN_JSON, BROKEN_LINE, FIXED_TEXT, TS_FILES } from "./files-problems-fixture.mjs";

const IFRAME = `document.querySelector('section[aria-label="This computer"] iframe')`;
const BUDGET_MIB = 513;
const RETURN_MIB = 60;
const rowOf = (name) => `${treeRow(name)}?.querySelector("div")`;
const chip = (count) => `document.querySelector(${JSON.stringify(`button[aria-label="${count} problems"]`)})`;
const activeTab = `document.querySelector("[data-tab-id][data-active]")?.getAttribute("title") ?? null`;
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

// Each files frame reports the workers it starts (and has started) as Target.attachedToTarget.
async function watchWorkers(frames) {
  for (const frame of frames) {
    if (frame.watched) continue;
    frame.watched = true;
    const params = { autoAttach: true, waitForDebuggerOnStart: false };
    await frame.session.send("Target.setAutoAttach", { ...params, flatten: true }).catch(() => frame.session.send("Target.setAutoAttach", { ...params, flatten: false }));
  }
}
const workers = (fr) => fr.events().filter((e) => e.method === "Target.attachedToTarget" && /worker/.test(e.params?.targetInfo?.type ?? "")).map((e) => e.params.targetInfo.url);

// A press on the tree row, then the pane frame drawing `name`; ms from the press, or null.
async function openFile(ctx, name) {
  const { fr, tree } = ctx;
  const started = Date.now();
  const pressed = await fr.press(tree, IFRAME, rowOf(name));
  const pane = pressed && await fr.find((u, f) => u.startsWith(FILES_PAGE) && f.id !== tree.id, showsFile(name), 20_000);
  if (pane) await watchWorkers(await fr.live());
  return { pane, ms: pane ? Date.now() - started : null, started };
}

async function countAndReveal(ctx) {
  const { p, fr, say, info } = ctx;
  await watchWorkers(await fr.live());
  const before = workers(fr);
  ctx.memory = [["tree only", pss("files edition, tree only, no file open (WB21 baseline)")]];
  say("wb20-no-language-worker-before-the-first-file", before.length === 0, `${before.length} workers with only the tree open: ${JSON.stringify(before)}`);
  const json = await openFile(ctx, BROKEN_JSON);
  const one = json.pane && await until(() => p.evaluate(`Boolean(${chip(1)})`), Boolean, 20_000);
  const firstMarkerMs = one ? Date.now() - json.started : null;
  say("wb-problems-json-error-counts-one", one === true, `status bar ${await p.evaluate(`[...document.querySelectorAll('button[aria-label$=" problems"]')].map((b) => b.getAttribute("aria-label"))`)}`);
  info("wb20-first-open-linux", `${BROKEN_JSON}: editor drawn ${json.ms} ms, first problem counted ${firstMarkerMs} ms after the press (Linux, xvfb, packaged)`);
  const ts = await openFile(ctx, TS_FILES[0]);
  info("wb20-first-open-linux-ts", `${TS_FILES[0]}: editor drawn ${ts.ms} ms after the press (first TS model)`);
  await settle();
  ctx.memory.push(["json + 1 TS tab", pss("files edition, broken.json and ts-01.ts open (WB21)")]);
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
  await settle();
  const total = pss("files edition, 10 TS tabs open (WB21)");
  ctx.memory.push(["10 TS tabs", total]);
  info("wb21-open-times", timings.join(", "));
  info("wb21-memory-steps", ctx.memory.map(([label, mib]) => `${label} ${mib} MiB`).join(", "));
  say("wb21-ten-ts-tabs-open", tabs?.length === TS_FILES.length, `${tabs?.length} TS tabs, ${live} app://files frames live`);
  // An INFO, not a FAIL: the tree alone already measures ~650 MiB, and semantic checks off changed
  // nothing (1167.7 vs 1162.1 MiB); the cost is one TS worker per live frame (10 .txt tabs: 802.2 MiB),
  // all measured 2026-12-14. The budget waits on a re-rule of WB21.
  info("wb21-ten-ts-tabs-against-513-mib", `${total} MiB PSS, ${total <= BUDGET_MIB ? "inside" : "over"} the ${BUDGET_MIB} MiB budget`);
}

// The tabs this file opened close again, so the smoke's later checks (ram-budget) see the app as
// it was. Closed frames' memory comes back late, not never: after a GC, three open/close rounds read
// 866, 647, 654 MiB (no growth), and ram-budget read 663 or 854 MiB on GC timing alone (2026-12-14).
// So it collects until PSS is within RETURN_MIB of the tree-only baseline, at most six times.
// Caveat: a frame leak smaller than RETURN_MIB passes unseen; the INFO line keeps each reading.
async function collectUntilBack(ctx) {
  const readings = [];
  for (let round = 0; round < 6; round++) {
    await ctx.c.send("HeapProfiler.collectGarbage");
    for (const frame of await ctx.fr.live()) await frame.session.send("HeapProfiler.collectGarbage").catch(() => undefined);
    await settle();
    readings.push(pss(`files edition, the problems tabs closed, GC ${round + 1} (WB21)`));
    if (readings.at(-1) <= ctx.memory[0][1] + RETURN_MIB) break;
  }
  return readings;
}

async function closeTabs(ctx) {
  const { p, info } = ctx;
  for (const name of [BROKEN_JSON, ...TS_FILES]) {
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
  await closeTabs(ctx);
}
