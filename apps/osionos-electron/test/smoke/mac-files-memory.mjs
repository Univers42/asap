// WB66 on the Mac: the files smoke's TS memory gates (WB60–WB63) and the unpark speed (WB50), driven
// over CDP against a test copy that mac-files-memory-run.sh started. Run with HOME at a scratch home
// so DISK_ROOT (files-disk-fixture.mjs) is a throwaway folder, never the owner's.
//   node mac-files-memory.mjs fixture <user-data-dir>   write the folder and grant it in that copy
//   node mac-files-memory.mjs memory                    B0, B1, B10 and X, PASS/FAIL lines
//   node mac-files-memory.mjs speed                     20 unparks of a 2,000-line .ts
//   node mac-files-memory.mjs median <log>...           medians and spreads of the memory runs
// Caveat: Linux reads B0 after the disk steps, with their text tabs open; this reads it after one
// text tab opens, so both B0s hold one pane frame, but Mac numbers (footprint, smoke-cdp.mjs) still
// compare only with Mac numbers.
import { mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { cdp, pageTarget } from "./smoke-cdp.mjs";
import { page, until } from "./machines-page.mjs";
import { FILES_PAGE, frames, treeRow } from "./machines-frames.mjs";
import { DISK, DISK_ROOT } from "./files-disk-fixture.mjs";
import { TS_FILES, writeProblemFiles } from "./files-problems-fixture.mjs";
import { openFile } from "./files-problems-probe.mjs";
import { countAndReveal, tenTabs, treeAndOneTs } from "./files-steps-problems.mjs";
import { stepsUnparkSpeed, writeLongTs } from "./files-steps-unpark-speed.mjs";

const SPREAD_MIB = 40;
const KEYS = ["B0", "B1", "B10", "dTS1", "d10", "X", "parked"];

function fixture(userData) {
  if (!userData?.includes(".asap-test") || !process.env.HOME?.includes(".asap-test")) throw new Error("refusing: the data dir and HOME must both be under ~/.asap-test");
  mkdirSync(DISK_ROOT, { recursive: true });
  writeFileSync(join(DISK_ROOT, DISK.save), `${DISK.save}\n`);
  writeProblemFiles(DISK_ROOT);
  writeLongTs(DISK_ROOT);
  const store = join(userData, "files-edition");
  mkdirSync(store, { recursive: true, mode: 0o700 });
  const root = { id: "5a0c1e7d2b3f4a69", realpath: realpathSync(DISK_ROOT), appOrigin: "app://files", addedAt: Date.now() };
  writeFileSync(join(store, "folders.json"), `${JSON.stringify({ roots: [root] }, null, 2)}\n`, { mode: 0o600 });
  console.log(`fixture: ${DISK_ROOT} granted in ${store}`);
}

async function connect() {
  const verdicts = [];
  const c = cdp((await pageTarget()).webSocketDebuggerUrl);
  await c.ready;
  for (const domain of ["Runtime", "Log", "Network", "Page"]) await c.send(`${domain}.enable`);
  const p = page(c, process.env.SMOKE_SHOTS);
  const say = (name, pass, detail) => verdicts.push(`${pass ? "PASS" : "FAIL"} ${name} — ${detail}`);
  const info = (name, detail) => verdicts.push(`INFO ${name} — ${detail}`);
  return { verdicts, ctx: { p, c, fr: frames(p), say, info } };
}

// The same press as files-steps-disk.mjs treeOfThisComputer, waiting for a fixture row instead.
async function openTree(ctx) {
  await ctx.p.evaluate(`(() => {
    const section = document.querySelector('section[aria-label="This computer"]');
    if (!section || section.querySelector("iframe")?.getBoundingClientRect().height > 0) return;
    [...section.querySelectorAll("button")].find((n) => n.textContent.trim() === "This computer")?.click();
  })()`);
  ctx.tree = await ctx.fr.find((u) => u.startsWith(FILES_PAGE) && !u.includes("?machine="), `Boolean(${treeRow(TS_FILES[0])})`, 30_000);
  ctx.say("wb66-this-computer-lists-the-fixture", Boolean(ctx.tree), ctx.tree ? `tree frame ${ctx.tree.url}` : `no files frame showed ${TS_FILES[0]} within 30 s`);
  return Boolean(ctx.tree);
}

async function memory(ctx) {
  const text = await openFile(ctx, DISK.save);
  ctx.say("wb66-one-text-tab-before-b0", Boolean(text.pane), text.pane ? `${DISK.save} drew in ${text.ms} ms` : `${DISK.save} never drew`);
  if (!text.pane) return;
  await treeAndOneTs(ctx);
  await countAndReveal(ctx);
  await tenTabs(ctx);
}

async function drive(mode) {
  const { verdicts, ctx } = await connect();
  try {
    if (await openTree(ctx)) await (mode === "memory" ? memory(ctx) : stepsUnparkSpeed(ctx));
  } catch (error) {
    ctx.say(`wb66-${mode}-steps`, false, `threw: ${error?.stack?.split("\n").slice(0, 3).join(" ") ?? error}`);
  }
  console.log(verdicts.join("\n"));
  ctx.c.close?.();
  process.exit(verdicts.some((v) => v.startsWith("FAIL")) ? 1 : 0);
}

const median = (values) => {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
};

// One row per run that printed its measures line, then the median and spread of each value (WB59).
function medians(logs) {
  const runs = logs.map((log) => {
    const line = readFileSync(log, "utf8").split("\n").find((l) => l.includes("wb60-memory-measures"));
    return line && Object.fromEntries(KEYS.map((k) => [k, Number(new RegExp(`\\b${k}=([\\d.]+)`).exec(line)?.[1])]));
  });
  runs.forEach((run, n) => console.log(`${logs[n]}: ${run ? KEYS.map((k) => `${k}=${run[k]}`).join(" ") : "no measures line (not counted)"}`));
  const counted = runs.filter(Boolean);
  if (!counted.length) return process.exit(1);
  for (const k of KEYS) {
    const values = counted.map((run) => run[k]).filter(Number.isFinite);
    const spread = Math.round((Math.max(...values) - Math.min(...values)) * 10) / 10;
    console.log(`${k.padEnd(6)} median ${median(values)} spread ${spread}${k !== "parked" && spread > SPREAD_MIB ? ` > ${SPREAD_MIB}: run 2 more (WB59)` : ""} over ${values.length} runs`);
  }
}

const [mode, ...rest] = process.argv.slice(2);
if (mode === "fixture") fixture(rest[0]);
else if (mode === "memory" || mode === "speed") await drive(mode);
else if (mode === "median") medians(rest);
else { console.error("usage: mac-files-memory.mjs fixture <user-data-dir> | memory | speed | median <log>..."); process.exit(2); }
