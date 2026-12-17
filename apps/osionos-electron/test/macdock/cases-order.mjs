// MD5, MD6, MD7, MD8, MD12 on the isolated copy (README): window order, pairing, hide and show.
//   node cases-order.mjs --port <cdp port> --pid <copy main pid> [--n 50] [--dock-title <title>]
// Covered = the host above the docked program in the window-server order, read by ./oracle poll.
// Caveat: every case judges [action, action + 500 ms]; a re-order later than 500 ms counts as a
// miss even if it lands, and a cover that comes back after 500 ms is not seen at all.
import { spawn } from "node:child_process";
import { copyFromArgv, dockSession } from "./drive-lib.mjs";
import { guard, oracle, pointer, releaseGuard, report, run, sleep, stamps, trace, windowsOf } from "./mac-env.mjs";
import { countRow, coveredRuns, endsCovered, isAt, isHidden, msUntil, skipRow, stateDiff, verdictRow } from "./measure-kit.mjs";

const WINDOW_MS = 500;
const { opt, page, copyPid } = await copyFromArgv(process.argv.slice(2));
const N = Number(opt.n ?? 50);

/** Runs `act` n times under one trace; each act returns the epoch ms the case starts from. */
async function coverCase(s, name, n, act, { focus } = {}) {
  const starts = [];
  let focusMisses = 0;
  guard();
  const samples = await trace(s.host.wid, s.prog.wid, async () => {
    for (let i = 0; i < n; i++) {
      starts.push(await act(i));
      await sleep(WINDOW_MS + 100);
      if (focus !== undefined && (await s.hasFocus()) !== focus) focusMisses++;
    }
  });
  const covered = starts.map((t) => Math.max(0, ...coveredRuns(samples, t, t + WINDOW_MS)));
  const misses = starts.filter((t) => endsCovered(samples, t + WINDOW_MS)).length;
  const rows = [verdictRow("MD5", `${name}_covered_ms`, covered, { p95Max: 50, minN: n }, misses)];
  if (focus !== undefined) rows.push(countRow("MD5", `${name}_host_key_wrong`, n, n, focusMisses));
  return rows;
}

const clickAt = ([x, y]) => stamps(pointer("click", Math.round(x), Math.round(y))).down;
// ASAP first, then the program: Cmd-Tab's "previous app" is then ASAP, never a third app.
const frontProgram = async (s) => {
  clickAt(await s.pad());
  await sleep(250);
  clickAt(s.inside());
  await sleep(250);
};

async function md5(s) {
  const pad = await s.pad();
  const rows = [];
  rows.push(...await coverCase(s, "a_click_host_outside_rect", N, () => clickAt(pad), { focus: true }));
  rows.push(...await coverCase(s, "b_click_inside_rect", N, () => clickAt(s.inside()), { focus: false }));
  rows.push(...await coverCase(s, "c_cmd_tab_to_asap", N, async () => {
    await frontProgram(s);
    return stamps(pointer("cmdtab")).cmdtab;
  }, { focus: true }));
  const title = opt["dock-title"] ?? "ASAP";
  const [count, x, y] = pointer("dockicon", title).trim().split(" ").map(Number);
  if (count !== 1) rows.push(skipRow("MD5", "d_dock_icon", `${count} Dock items titled "${title}" (the installed app shares it?); pass --dock-title`));
  else rows.push(...await coverCase(s, "d_dock_icon", N, async () => { await frontProgram(s); return clickAt([x, y]); }, { focus: true }));
  rows.push(...await coverCase(s, "e_second_instance_focus", N, async () => {
    await frontProgram(s);
    return secondInstance();
  }, { focus: true }));
  return rows;
}

// MD5 (e) stand-in: the fuses forbid injecting into main, so the steal is the product's own
// second-instance path (main.js: a second launch focuses the window), started with the same data dir.
function secondInstance() {
  const command = run("/bin/ps", ["-o", "command=", "-p", copyPid]);
  const exe = command.match(/^(.*?\.app\/Contents\/MacOS\/[^ ]+)/u)?.[1];
  const dataDir = command.match(/--user-data-dir=(\S+)/u)?.[1];
  if (!exe || !dataDir) throw new Error(`cannot read the copy's executable or data dir from: ${command}`);
  const home = dataDir.replace(/\/ud-copy-/u, "/home-copy-");
  const t = Date.now();
  spawn(exe, [`--user-data-dir=${dataDir}`, "--use-mock-keychain"], {
    env: { ...process.env, HOME: home, CFFIXED_USER_HOME: home, ASAP_MAC_DOCK: "1" }, stdio: "ignore", detached: true,
  }).unref();
  return t;
}

/** MD6: nothing but the host and the program on this Space, then the same clicks as MD5 a/b. */
async function md6(s) {
  const others = oracle("state", s.host.wid, s.prog.wid).split("\n").filter((l) => l.split(" ")[1] === "0");
  if (others.length) return [skipRow("MD6", "empty_below", `${others.length} other layer-0 window(s) on this Space; run it on an empty Space`)];
  const pad = await s.pad();
  const rows = await coverCase(s, "md6_empty_below", 20, (i) => clickAt(i % 2 ? s.inside() : pad));
  return rows.map((r) => ({ ...r, line: r.line.replace(/^MD5/u, "MD6") }));
}

/** MD7: 100 order cycles leave every other window exactly where it was. */
async function md7(s) {
  const pad = await s.pad();
  guard();
  const before = oracle("state", s.host.wid, s.prog.wid);
  for (let i = 0; i < 100; i++) {
    clickAt(i % 2 ? s.inside() : pad);
    await sleep(120);
  }
  await sleep(500);
  const diff = stateDiff(before, oracle("state", s.host.wid, s.prog.wid));
  if (diff.length) console.log(diff.join("\n"));
  return [countRow("MD7", "other_windows_changed_lines", 100, 100, diff.length)];
}

/** MD8: N docks of a fresh TextEdit; the docked window is the one the AX ground truth names. */
async function md8(s) {
  let wrong = 0;
  for (let i = 0; i < N; i++) {
    if (i % 10 === 0) guard();
    s.prog = null;
    await s.open();
    const prog = s.prog;
    const atFrame = windowsOf(prog.pid).filter(isAtFrame(s.frame));
    const axIds = oracle("axwid", prog.pid).split("\n").map((l) => Number(l.split("\t")[1]));
    if (atFrame.length !== 1 || atFrame[0].wid !== prog.wid || !axIds.includes(prog.wid)) {
      wrong++;
      console.log(`MD8 wrong pairing #${i}: atFrame=${JSON.stringify(atFrame)} prog=${prog.wid} ax=${axIds}`);
    }
    await s.close();
    process.kill(prog.pid, "SIGTERM");
    await sleep(800);
  }
  return [countRow("MD8", "wrong_pairings", N, 50, wrong)];
}
const isAtFrame = (f) => (w) => Math.abs(w.x - f.x) <= 1 && Math.abs(w.y - f.y) <= 1 && Math.abs(w.w - f.w) <= 1 && Math.abs(w.h - f.h) <= 1;

/** MD12: a tab switch hides the program (place null) and switching back shows it aligned. */
async function md12(s) {
  const hides = [];
  const shows = [];
  guard();
  const samples = await trace(s.host.wid, s.prog.wid, async () => {
    for (let i = 0; i < N; i++) {
      const tHide = Date.now();
      await s.place(null);
      await sleep(400);
      const tShow = Date.now();
      await s.place(s.rect);
      await sleep(400);
      hides.push(tHide);
      shows.push(tShow);
    }
  });
  const frame = s.frame;
  const hideMs = hides.map((t) => msUntil(samples, t, isHidden) ?? Infinity);
  const showMs = shows.map((t) => msUntil(samples, t, isAt(frame)) ?? Infinity);
  const missed = (list) => list.filter((v) => v === Infinity).length;
  return [
    verdictRow("MD12", "hide_ms", hideMs, { p95Max: 30, minN: 50 }, missed(hideMs)),
    verdictRow("MD12", "show_aligned_ms", showMs, { p95Max: 60, minN: 50 }, missed(showMs)),
  ];
}

const rows = [];
const s = await dockSession(page, copyPid);
try {
  guard();
  await s.open();
  rows.push(...await md5(s), ...await md6(s), ...await md7(s), ...await md12(s));
  await s.close();
  process.kill(s.prog.pid, "SIGTERM");
  rows.push(...await md8(s));
} finally {
  await s.cleanup().catch(() => {});
  page.close();
  releaseGuard();
}
process.exitCode = report("cases-order", rows);
