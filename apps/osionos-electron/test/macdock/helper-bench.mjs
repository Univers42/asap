// MD3, MD21 (info), MD25: the product helper and client alone, no copy of the app needed except
// for the optional --copy-name orphan check. Runs ON THE MAC (README); never in CI.
//   node helper-bench.mjs [--n 200] [--fuzz 10000] [--seed <int>] [--copy-name <name>]
// Caveat: the set RTT is measured on TextEdit's window; an app with a slower AX server answers
// later, so the number is the helper's floor on a cooperative app, not a bound for every program.
import { spawn } from "node:child_process";
import { writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { performance } from "node:perf_hooks";
import { createMacDockClient } from "../../native/macDockClient.mjs";
import { alive, guard, options, pids, releaseGuard, report, run, sleep, waitFor } from "./mac-env.mjs";
import { countRow, fuzzLine, seededRandom, skipRow, verdictRow } from "./measure-kit.mjs";

const HELPER = new URL("../../native/macDockHelper.js", import.meta.url).pathname;
const OSASCRIPT = "/usr/bin/osascript";
const TEXTEDIT = "TextEdit.app/Contents/MacOS/TextEdit";
const opt = { n: "200", fuzz: "10000", seed: String(Date.now() % 2147483647), ...options(process.argv.slice(2), []) };
const N = Number(opt.n);

const client = (onDeath = () => {}) => createMacDockClient({ spawn, helperPath: HELPER, onDeath, answerMs: 5000 });

async function spawnToFirstAnswer() {
  const times = [];
  for (let i = 0; i < N; i++) {
    const c = client();
    const t0 = performance.now();
    await c.request("ping");
    times.push(performance.now() - t0);
    c.close();
    await sleep(30);
  }
  return verdictRow("MD3", "spawn_to_first_answer_ms", times, { p95Max: 300, minN: 200 });
}

async function openTextEdit() {
  const before = new Set(pids(TEXTEDIT));
  const file = join(tmpdir(), `macdock-bench-${process.pid}.txt`);
  writeFileSync(file, "md3 set rtt\n");
  run("/usr/bin/open", ["-g", "-n", "-a", "TextEdit", file]);
  const pid = await waitFor(() => pids(TEXTEDIT).find((p) => !before.has(p)), 10000, "a new TextEdit");
  await sleep(1500);
  return pid;
}

async function setRoundTrip(pid) {
  const c = client();
  await c.request("allow", [pid]);
  const wins = await waitFor(async () => {
    const r = await c.request("windows", [pid]);
    return r.wins?.length ? r.wins : null;
  }, 10000, "TextEdit's AX window");
  await c.request("bind", [pid, wins[0].i]);
  const times = [];
  for (let i = 0; i < N; i++) {
    const x = 200 + (i % 20) * 4;
    const t0 = performance.now();
    await c.request("set", [pid, x, 200, 600, 400]);
    times.push(performance.now() - t0);
  }
  const trust = await c.request("trust", ["check"]);
  c.close();
  return [verdictRow("MD3", "set_rtt_ms", times, { p95Max: 12, minN: 200 }), { ok: trust.trusted === true, line: `MD21 trust trusted=${trust.trusted} ${trust.trusted === true ? "PASS" : "FAIL not trusted: grant the copy Accessibility"}` }];
}

/** MD3 exit: the helper ends by itself within 1 s once its stdin closes (the last undock). */
async function exitAfterStdinEnd() {
  const times = [];
  for (let i = 0; i < 20; i++) {
    const child = spawn(OSASCRIPT, ["-l", "JavaScript", HELPER], { stdio: ["pipe", "pipe", "ignore"] });
    await new Promise((resolve) => { child.stdout.once("data", resolve); child.stdin.write("1 ping\n"); });
    const t0 = performance.now();
    const exited = new Promise((resolve) => child.once("exit", resolve));
    child.stdin.end();
    const late = await Promise.race([exited.then(() => false), sleep(3000).then(() => true)]);
    if (late) child.kill("SIGKILL");
    times.push(late ? Infinity : performance.now() - t0);
  }
  return verdictRow("MD3", "exit_after_last_undock_ms", times, { maxMax: 1000, minN: 20 });
}

/** MD25: raw lines straight to the helper (the client's encoder would refuse them). */
async function fuzz(pid) {
  const random = seededRandom(Number(opt.seed));
  const child = spawn(OSASCRIPT, ["-l", "JavaScript", HELPER], { stdio: ["pipe", "pipe", "ignore"] });
  let answers = 0;
  let exited = false;
  let buffered = "";
  child.on("exit", () => { exited = true; });
  child.stdout.setEncoding("utf8");
  child.stdout.on("data", (chunk) => {
    buffered += chunk;
    const lines = buffered.split("\n");
    buffered = lines.pop();
    answers += lines.length;
  });
  const total = Number(opt.fuzz);
  const known = { pids: [pid], windows: [] };
  let sent = 0;
  while (sent < total && !exited) {
    const batch = [];
    for (let i = 0; i < 100 && sent < total; i++, sent++) batch.push(fuzzLine(random, sent + 1, known));
    batch.push(`${sent + 900000} ping`);
    const want = answers + batch.length;
    child.stdin.write(`${batch.join("\n")}\n`);
    await waitFor(() => answers >= want || exited, 10000, "the fuzz batch answers").catch(() => {});
    if (answers < want) break;
  }
  const crashed = exited ? 1 : 0;
  const unanswered = sent + Math.ceil(sent / 100) - answers;
  child.stdin.end();
  return [
    countRow("MD25", `fuzz_crashes seed=${opt.seed}`, sent, 10000, crashed),
    countRow("MD25", `fuzz_unanswered_lines seed=${opt.seed}`, sent, 10000, unanswered),
  ];
}

/** MD25: main killed with -9 → its helper sees stdin EOF and exits within 1 s. */
async function orphanAfterKill() {
  const times = [];
  const parentCode = `const c=require("node:child_process").spawn(${JSON.stringify(OSASCRIPT)},["-l","JavaScript",${JSON.stringify(HELPER)}],{stdio:["pipe","pipe","ignore"]});c.stdout.once("data",()=>console.log(c.pid));c.stdin.write("1 ping\\n");setInterval(()=>{},1e6);`;
  for (let i = 0; i < 20; i++) {
    const parent = spawn(process.execPath, ["-e", parentCode], { stdio: ["ignore", "pipe", "ignore"] });
    const helperPid = await new Promise((resolve) => parent.stdout.once("data", (d) => resolve(Number(String(d).trim()))));
    parent.kill("SIGKILL");
    const t0 = performance.now();
    const gone = await waitFor(() => !alive(helperPid), 3000, "the orphan helper to exit").then(() => true, () => false);
    if (!gone) process.kill(helperPid, "SIGKILL");
    times.push(gone ? performance.now() - t0 : Infinity);
  }
  return verdictRow("MD25", "helper_exit_after_main_kill9_ms", times, { maxMax: 1000, minN: 20 });
}

/** The same on the isolated copy: its main dies with -9 while a program is docked. */
async function copyOrphan(name) {
  if (!name) return skipRow("MD25", "copy_main_kill9", "no --copy-name (dock a program in the copy first)");
  const helpers = pids(`copy-${name}/.*macDockHelper[.]js`);
  const mains = pids(`[.]asap-test/copy-${name}/.*[.]app/Contents/MacOS/`);
  if (helpers.length !== 1 || mains.length !== 1) return skipRow("MD25", "copy_main_kill9", `helpers=${helpers.length} mains=${mains.length}, want 1 and 1`);
  process.kill(mains[0], "SIGKILL");
  const t0 = performance.now();
  const gone = await waitFor(() => !alive(helpers[0]), 3000, "the copy's helper to exit").then(() => true, () => false);
  return verdictRow("MD25", "copy_helper_exit_after_main_kill9_ms", [gone ? performance.now() - t0 : Infinity], { maxMax: 1000, minN: 1 });
}

const rows = [];
guard();
try {
  rows.push(await spawnToFirstAnswer());
  const pid = await openTextEdit();
  try {
    rows.push(...await setRoundTrip(pid));
    rows.push(await exitAfterStdinEnd());
    guard();
    rows.push(...await fuzz(pid));
  } finally {
    process.kill(pid, "SIGTERM");
  }
  rows.push(await orphanAfterKill());
  rows.push(await copyOrphan(opt["copy-name"]));
} finally {
  releaseGuard();
}
process.exitCode = report("helper-bench", rows);
