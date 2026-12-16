// Problems from Monaco's own language workers, in the packaged files edition (workbench ruling WB20-22,
// amendments 1 and 2), on the files files-problems-fixture.mjs wrote into the granted folder: a JSON
// file with one error makes the status bar say 1, a click on that problem brings its tab back at its
// line, the fixed text written to disk clears it, the workers come from app://files only and start
// with the first file, a hidden TS tab parks its worker (files-steps-park.mjs), and the package's PSS
// meets amendment 2's deltas: WB61 one TS tab over the tree, WB62 ten TS tabs over the tree, WB63 per
// parked frame; amendment 3's B10 ceilings: WB69 over develop's tree, WB70 the hard stop; WB54 ten
// JSON tabs, WB52 once every tab is closed again.
// Caveat: "first open" is timed from the press on the tree row to the editor drawn in the new frame,
// and to the status bar's count, by polling every 250 ms (until()), on Linux under xvfb: it is not
// the Mac's number and it is up to 250 ms late.
// Caveat: one run's FAIL lines judge one run; the ruling judges the median of three quiet runs
// (WB59), read from the wb60-memory-measures line of each run's summary.
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { until } from "./machines-page.mjs";
import { FILES_PAGE, treeRow } from "./machines-frames.mjs";
import { drawRow } from "./machines-tree.mjs";
import { DISK_ROOT } from "./files-disk-fixture.mjs";
import { BROKEN_JSON, BROKEN_LINE, BROKEN_TS, FIXED_TEXT, JSON_FILES, TS_FILES } from "./files-problems-fixture.mjs";
import { activeTab, aliveIn, aliveInPanes, chip, collected, languageWorkers, openFile, paneFrames, problemRow, pss, settle, sleep, startedIn, watchWorkers, workers } from "./files-problems-probe.mjs";
import { stepsLanguageMenu } from "./files-steps-language-menu.mjs";
import { stepsPark } from "./files-steps-park.mjs";
import { B10_HARD_STOP_MIB, MIN_PARKED, OVER_DEV_TREE_MIB, PER_PARKED_MIB, TEN_DELTA_MIB, TS1_DELTA_MIB } from "./memory-medians.mjs";

// Amendment 2 (workbench ruling), PSS in MiB: WB61 ΔTS1 = B1 − B0, WB62 Δ10 = B10 − B0,
// WB63 X = (B10 − B1) / parked frames over at least MIN_PARKED; WB54 ten JSON tabs; WB52 the
// return to B0 once every tab is closed. B0 alone is INFO (WB60). Amendment 3: B10 ≤ develop's B0
// + OVER_DEV_TREE_MIB (WB69, develop's B0 handed in by the paired driver) and ≤ B10_HARD_STOP_MIB (WB70).
const B0_INFO_MIB = 720;
const JSON_BUDGET_MIB = 850;
const RETURN_MIB = 60;
const PARK_AFTER_MS = 30_000;
// Monaco 0.56 stops a JSON worker 2 min after its last request, checked every 30 s (json/workerManager.js).
const JSON_IDLE_MS = 150_000;
const TS_WORKER = /ts\.worker/;
const JSON_WORKER = /json\.worker/;
const EDITOR_WORKER = /editor\.worker/;
const OTHER_LANGUAGE_WORKER = /(json|css|html)\.worker/;
const workUrl = /^(app:\/\/files\/|blob:app:\/\/files\/)/;
const fileUrl = /^(app:\/\/files\/|blob:|data:)/;

// osionos commit fbd1dc356 turns "Check TypeScript and JavaScript" off by default; turn it on in
// ui-storage before opening .ts tabs so the problems and memory checks measure TS workers.
export async function turnTsProblemsOn(ctx) {
  const { p, c, fr } = ctx;
  const already = await p.evaluate(`(() => {
    const raw = localStorage.getItem("ui-storage");
    const data = raw ? JSON.parse(raw) : {};
    if (data.state?.tsProblems === true) return true;
    localStorage.setItem("ui-storage", JSON.stringify({ ...data, state: { ...(data.state ?? {}), tsProblems: true } }));
    return false;
  })()`);
  if (already) return;
  if (c?.documentsInFlight) {
    // Caveat: only loads seen after Network.enable count; a load already in flight at attach is not waited on.
    for (let i = 0; i < 30 && c.documentsInFlight().length; i++) await sleep(500);
  }
  await p.send("Page.reload", { ignoreCache: true });
  // Caveat: fixed 10 s wait after reload mirrors files-smoke.mjs; a slower host may still be mounting frames.
  await sleep(10_000);
  await p.evaluate(`(() => {
    const section = document.querySelector('section[aria-label="This computer"]');
    const frame = section?.querySelector("iframe");
    if (!section || !frame || frame.getBoundingClientRect().height > 0) return;
    [...section.querySelectorAll("button")].find((n) => n.textContent.trim() === "This computer")?.click();
  })()`);
  // The reloaded list starts at its top and draws only the rows in view; the fixture's earlier
  // steps add files and folders above the TS ones, so the frame is found by its tree, then scrolled.
  const tree = await fr.find((u) => u.startsWith(FILES_PAGE) && !u.includes("?machine="), `Boolean(document.querySelector("[role=tree]"))`, 20_000);
  ctx.tree = tree && (await drawRow(fr, tree, treeRow(TS_FILES[0]))) ? tree : null;
}

async function tsOffByDefault(ctx) {
  const { p, say } = ctx;
  const broken = await openFile(ctx, BROKEN_TS);
  // Caveat: fixed 3 s wait for Monaco to settle; a slower host could report diagnostics after 3 s.
  await sleep(3000);
  const zero = broken.pane && await p.evaluate(`Boolean(${chip(0)})`);
  const status = await p.evaluate(`[...document.querySelectorAll('button[aria-label$=" problems"]')].map((b) => b.getAttribute("aria-label"))`);
  say("wb73-ts-off-by-default", zero === true, `${BROKEN_TS} ${broken.pane ? "opened" : "never opened"}, status bar ${JSON.stringify(status)}`);
  const title = await p.evaluate(`[...document.querySelectorAll("[data-tab-id]")].map((t) => t.getAttribute("title")).find((t) => t?.includes(${JSON.stringify(BROKEN_TS)})) ?? null`);
  if (title) await p.press(`document.querySelector(${JSON.stringify(`button[aria-label="Close ${title}"]`)})`);
}

// Caveat: B0 and B1 drift with the host (another smoke, page cache, xvfb) by tens of MiB between
// runs (734-772 tree only on one host, 2026-12-14); only the deltas inside one run are gated, and
// develop's B0 is compared to this unit's by alternating runs (WB60), not by this absolute line.
export async function treeAndOneTs(ctx) {
  await turnTsProblemsOn(ctx);
  const { fr, say, info } = ctx;
  await watchWorkers(await fr.live());
  const before = languageWorkers(fr);
  const b0 = await collected(ctx, "files edition, tree only, no file open (WB60 B0)");
  ctx.memory = [["B0 tree only", b0.mib]];
  info("wb60-b0-tree-only", `${b0.mib} MiB PSS, ${b0.mib <= B0_INFO_MIB ? "within" : "over"} the former ${B0_INFO_MIB} (INFO since amendment 2; 5 s settle, gc ${b0.gc})`);
  say("wb20-no-language-worker-before-the-first-file", before.length === 0, `${before.length} language workers before the first JSON or TS file: ${JSON.stringify(before)}`);
  const ts = await openFile(ctx, TS_FILES[0]);
  info("wb20-first-open-linux-ts", `${TS_FILES[0]}: editor drawn ${ts.ms} ms after the press (first TS model)`);
  await until(() => aliveInPanes(ctx, TS_WORKER), (n) => n > 0, 15_000);
  const b1 = await collected(ctx, "files edition, ts-01.ts the only file open (WB61 B1)");
  const others = await aliveInPanes(ctx, OTHER_LANGUAGE_WORKER);
  ctx.b1 = b1.mib;
  ctx.memory.push(["B1 one TS tab only", b1.mib]);
  const delta = Math.round((b1.mib - b0.mib) * 10) / 10;
  say("wb61-one-ts-tab-within-130-mib-of-the-tree", Boolean(ts.pane) && others === 0 && delta <= TS1_DELTA_MIB, `B1 ${b1.mib} − B0 ${b0.mib} = ${delta} MiB, budget ${TS1_DELTA_MIB}; ${await aliveInPanes(ctx, TS_WORKER)} TS and ${others} JSON/CSS/HTML workers alive (5 s settle, gc ${b1.gc})`);
}

export async function countAndReveal(ctx) {
  const { p, fr, say, info } = ctx;
  const json = await openFile(ctx, BROKEN_JSON);
  const one = json.pane && await until(() => p.evaluate(`Boolean(${chip(1)})`), Boolean, 20_000);
  const firstMarkerMs = one ? Date.now() - json.started : null;
  say("wb-problems-json-error-counts-one", one === true, `status bar ${await p.evaluate(`[...document.querySelectorAll('button[aria-label$=" problems"]')].map((b) => b.getAttribute("aria-label"))`)}`);
  info("wb20-first-open-linux", `${BROKEN_JSON}: editor drawn ${json.ms} ms, first problem counted ${firstMarkerMs} ms after the press (Linux, xvfb, packaged)`);
  await openFile(ctx, TS_FILES[0]);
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

async function parkedPanes({ p, info }, panes) {
  const selector = 'iframe[title^="File on "]';
  const elements = await p.evaluate(`[...document.querySelectorAll(${JSON.stringify(selector)})].map((el) => {
    const { width, height } = el.getBoundingClientRect();
    const visible = el.checkVisibility({ opacityProperty: true, visibilityProperty: true });
    return { src: el.src, visible, width, height };
  })`);
  const shared = new Set(elements.map((el) => el.src)).size < elements.length;
  if (shared) {
    // Local tabs share a src and DevTools target order need not match DOM order.
    const { root } = (await p.send("DOM.getDocument")).result;
    const { nodeIds } = (await p.send("DOM.querySelectorAll", { nodeId: root.nodeId, selector })).result;
    await Promise.all(elements.map(async (el, i) => {
      const { node } = (await p.send("DOM.describeNode", { nodeId: nodeIds[i] })).result;
      el.frameId = node.frameId;
    }));
  }
  const shown = [];
  const parked = [];
  const seen = [];
  for (const frame of panes) {
    const el = elements.find((item) => item.src === frame.url && (!shared || item.frameId === frame.id));
    seen.push(`${el ? `${el.visible ? "visible" : "hidden"} ${Math.round(el.width)}x${Math.round(el.height)}` : "no element"}: ts ${startedIn(frame, TS_WORKER)}/${aliveIn(frame, TS_WORKER)}, editor ${startedIn(frame, EDITOR_WORKER)}/${aliveIn(frame, EDITOR_WORKER)} started/alive`);
    if (!el) continue;
    // WB74 can dispose the shown TS worker while Monaco still needs its editor worker.
    if (el.visible && el.width > 0 && el.height > 0) shown.push(frame);
    else if (startedIn(frame, TS_WORKER) > 0 && aliveIn(frame, TS_WORKER) === 0) parked.push(frame);
  }
  const counts = shown.map((frame) => `${aliveIn(frame, TS_WORKER)} TS and ${aliveIn(frame, EDITOR_WORKER)} editor workers alive`);
  info("wb63-shown-frame", (counts.join(", ") || "no shown pane") + (shared ? "; multiple iframes share one src" : ""));
  info("wb63-pane-frames", `${elements.length} file iframes in the page; ${seen.join("; ")}`);
  return parked;
}

// WB62 and WB63: ten TS tabs open (TS_FILES[0] already is), PSS 30 s after the last switch, when
// every hidden TS frame the pane keeps has parked its worker. A parked frame is a hidden pane that started a
// TS worker that has since detached; X spreads B10 − B1 over them. Fewer than MIN_PARKED is a
// FAIL to measure: the fix is more tabs or panes, never a larger budget.
export async function tenTabs(ctx) {
  const { p, say, info } = ctx;
  const timings = [];
  let last = Date.now();
  for (const name of TS_FILES.slice(1)) {
    const opened = await openFile(ctx, name);
    timings.push(`${name} ${opened.ms}`);
    if (opened.pane) last = Date.now();
  }
  const tabs = await p.evaluate(`[...document.querySelectorAll("[data-tab-id]")].map((t) => t.getAttribute("title")).filter((t) => t?.endsWith(".ts"))`);
  await sleep(Math.max(0, PARK_AFTER_MS + 1000 - (Date.now() - last)));
  const panes = await paneFrames(ctx);
  const parkedFrames = await parkedPanes(ctx, panes);
  const parked = parkedFrames.length;
  const parkedEditorWorkers = parkedFrames.reduce((sum, frame) => sum + aliveIn(frame, EDITOR_WORKER), 0);
  const alive = await aliveInPanes(ctx, TS_WORKER);
  const b0 = ctx.memory[0][1];
  const b10 = await collected(ctx, "files edition, 10 TS tabs, 30 s after the last switch (WB62 B10)");
  ctx.memory.push(["B10 ten TS tabs +30 s", b10.mib]);
  info("wb21-open-times", timings.join(", "));
  say("wb21-ten-ts-tabs-open", tabs?.length === TS_FILES.length, `${tabs?.length} TS tabs, ${panes.length} pane frames live, ${parked} parked, ${alive} TS workers alive in them`);
  const delta = Math.round((b10.mib - b0) * 10) / 10;
  say("wb62-ten-ts-tabs-within-200-mib-of-the-tree", delta <= TEN_DELTA_MIB, `B10 ${b10.mib} − B0 ${b0} = ${delta} MiB, budget ${TEN_DELTA_MIB} (5 s settle, gc ${b10.gc})`);
  wb69OverDevelopTree(ctx, b10.mib);
  say("wb70-ten-ts-tabs-within-1000-mib", b10.mib <= B10_HARD_STOP_MIB, `${b10.mib} MiB PSS, hard stop ${B10_HARD_STOP_MIB} (5 s settle, gc ${b10.gc})`);
  // fileTsPark stops the frame's editor worker through Monaco internals; a Monaco upgrade that drops them shows here.
  say("wb63-parked-frames-hold-no-editor-worker", parked > 0 && parkedEditorWorkers === 0, `${parkedEditorWorkers} editor workers alive in ${parked} parked frames`);
  const perParked = parked > 0 ? Math.round(((b10.mib - ctx.b1) / parked) * 10) / 10 : null;
  if (parked < MIN_PARKED) say("wb63-x-per-parked-frame-within-30-mib", false, `FAIL to measure: ${parked} parked frames (${panes.length} live), need ${MIN_PARKED}; raise the tab or pane count, never the budget`);
  else say("wb63-x-per-parked-frame-within-30-mib", perParked <= PER_PARKED_MIB, `(B10 ${b10.mib} − B1 ${ctx.b1}) / ${parked} parked = ${perParked} MiB per parked frame, budget ${PER_PARKED_MIB}; ${panes.length} pane frames live`);
  info("wb60-memory-measures", `B0=${b0} B1=${ctx.b1} B10=${b10.mib} dTS1=${Math.round((ctx.b1 - b0) * 10) / 10} d10=${delta} X=${perParked} live=${panes.length} parked=${parked}`);
}

// WB54: ten JSON tabs, then PSS 150 s after the last switch, once every JSON worker has idled out.
// WB69 compares medians of one paired window, which one run cannot see: the paired driver hands in
// develop's B0 median as FILES_DEV_B0_MIB, and judges the 5-run medians itself. Without it (a lone
// run, the Mac) the line is INFO; a value that is not a number is a FAIL, never a guess.
function wb69OverDevelopTree({ say, info }, b10) {
  const given = process.env.FILES_DEV_B0_MIB ?? "";
  const name = "wb69-ten-ts-tabs-within-200-mib-of-develops-tree";
  if (given === "") return info(name, `not judged in this run: no FILES_DEV_B0_MIB from a paired driver (B10 ${b10} MiB)`);
  const devB0 = Number(given);
  if (!Number.isFinite(devB0) || devB0 <= 0) return say(name, false, `FILES_DEV_B0_MIB=${given} is not a MiB figure`);
  say(name, b10 <= devB0 + OVER_DEV_TREE_MIB, `B10 ${b10} ≤ develop B0 ${devB0} + ${OVER_DEV_TREE_MIB} = ${Math.round((devB0 + OVER_DEV_TREE_MIB) * 10) / 10} MiB`);
}

async function tenJsonTabs(ctx) {
  const { say, info } = ctx;
  let last = Date.now();
  for (const name of JSON_FILES) if ((await openFile(ctx, name)).pane) last = Date.now();
  const frames = (await paneFrames(ctx)).length;
  const busy = await aliveInPanes(ctx, JSON_WORKER);
  await sleep(Math.max(0, JSON_IDLE_MS - (Date.now() - last)));
  const total = await collected(ctx, "files edition, 10 JSON tabs, 150 s after the last switch (WB54)");
  ctx.memory.push(["10 JSON tabs +150 s", total.mib]);
  info("wb54-json-workers", `${busy} JSON workers alive after the last switch, ${await aliveInPanes(ctx, JSON_WORKER)} at 150 s, ${frames} pane frames live`);
  say("wb54-ten-json-tabs-150-s-within-850-mib", total.mib <= JSON_BUDGET_MIB, `${total.mib} MiB PSS, budget ${JSON_BUDGET_MIB} (5 s settle, gc ${total.gc})`);
}

// Closed frames' memory comes back late, not never: after a GC, three open/close rounds read 866,
// 647, 654 MiB (no growth), and ram-budget read 663 or 854 MiB on GC timing alone (2026-12-14).
// So it collects until PSS is within RETURN_MIB of B0, at most six times.
// Caveat: a frame leak smaller than RETURN_MIB passes unseen; the INFO line keeps each reading.
async function collectUntilBack(ctx) {
  const readings = [];
  for (let round = 0; round < 6; round++) {
    readings.push(await collected(ctx, `files edition, the problems tabs closed, round ${round + 1} (WB52)`));
    if (readings.at(-1).mib <= ctx.memory[0][1] + RETURN_MIB) break;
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
  const after = pss("files edition, the problems tabs closed again (WB52)");
  const readings = await collectUntilBack(ctx);
  info("wb52-memory-after-closing", `${after} MiB, then ${readings.map((r) => `${r.mib} (gc ${r.gc})`).join(", ")} MiB (B0 ${ctx.memory[0][1]}), tabs left ${JSON.stringify(left)}`);
  return readings.at(-1);
}

// WB22 (and WB18's "no request off app://files"): what the files frames loaded and started.
function wb22(ctx) {
  const { fr, say } = ctx;
  const started = workers(fr);
  const off = started.filter((url) => !workUrl.test(url));
  say("wb22-workers-from-app-files-only", started.length > 0 && off.length === 0, `${started.length} workers, ${off.length} off app://files: ${JSON.stringify([...new Set(started)].slice(0, 6))}`);
  const requests = fr.events().filter((e) => e.method === "Network.requestWillBeSent").map((e) => e.params.request.url);
  const away = requests.filter((url) => !fileUrl.test(url));
  say("wb18-files-frames-request-nothing-off-app-files", away.length === 0, `${requests.length} requests, off: ${JSON.stringify(away.slice(0, 5))}`);
}

export async function stepsProblems(ctx) {
  if (!ctx.tree) return ctx.say("wb-problems-steps", false, "no tree frame of this computer");
  await tsOffByDefault(ctx);
  await turnTsProblemsOn(ctx);
  if (!ctx.tree) return ctx.say("wb-problems-steps", false, "no tree frame of this computer after reload");
  await treeAndOneTs(ctx);
  await countAndReveal(ctx);
  await tenTabs(ctx);
  await stepsPark(ctx);
  wb22(ctx);
  await stepsLanguageMenu(ctx);
  await closeTabs(ctx, [BROKEN_JSON, BROKEN_TS, ...TS_FILES]);
  await tenJsonTabs(ctx);
  const back = await closeTabs(ctx, JSON_FILES);
  ctx.say("wb52-every-tab-closed-returns-within-60-mib", back.mib <= ctx.memory[0][1] + RETURN_MIB, `${back.mib} MiB PSS (5 s settle, gc ${back.gc}), B0 ${ctx.memory[0][1]} + ${RETURN_MIB}`);
  ctx.info("wb51-memory-steps", ctx.memory.map(([label, mib]) => `${label} ${mib} MiB`).join(", "));
}
