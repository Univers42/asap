// MD4 and MD27 on the isolated copy (README): the docked program follows the host through title-
// bar drags and edge resizes, with ASAP front (MD4) and with the program front (MD27).
//   node cases-follow.mjs --port <cdp port> --pid <copy main pid> [--n 20]
// Trail = distance between the program's origin and host origin + the offset it had at rest.
// Caveat: the pointer moves in 8 ms steps, not at a hand's uneven speed; a real drag with a faster
// flick can trail further than these drags show. Helper CPU is sampled every 50 ms, so a spike
// shorter than one sample is averaged into it, never seen alone.
import { copyFromArgv, dockSession } from "./drive-lib.mjs";
import { guard, pointer, pointerAsync, record, releaseGuard, report, run, sleep, stamps, trace, windowsOf } from "./mac-env.mjs";
import { coveredRuns, endsCovered, isHidden, msUntil, skipRow, verdictRow } from "./measure-kit.mjs";

const STEPS = 40;
const STEP_MS = 8;
const SETTLE_MS = 500;
const { opt, page, copyPid } = await copyFromArgv(process.argv.slice(2));
const N = Number(opt.n ?? 20);

// Out and back, so the host ends every pair where it started and never leaves the screen.
const MOVES = [[200, 0], [-200, 0], [0, 150], [0, -150], [160, 120], [-160, -120]];

function helperPid() {
  const out = run("/usr/bin/pgrep", ["-P", copyPid, "-f", "macDockHelper"]).trim().split("\n").filter(Boolean);
  if (out.length !== 1) throw new Error(`expected one docking helper under pid ${copyPid}, found ${out.length}`);
  return Number(out[0]);
}

/** The program's offset from the host right now, from the window server. */
function restOffset(s) {
  const host = windowsOf(s.copyPid).find((w) => w.wid === s.host.wid);
  const prog = windowsOf(s.prog.pid).find((w) => w.wid === s.prog.wid);
  if (!host || !prog) throw new Error("the host or the docked window is gone");
  return { host, dx: prog.x - host.x, dy: prog.y - host.y };
}

const alignedTo = (dx, dy) => (x) => !isHidden(x) && Math.hypot(x.prog.x - (x.host.x + dx), x.prog.y - (x.host.y + dy)) <= 1;
const trailMax = (samples, t0, t1, dx, dy) => Math.max(0, ...samples
  .filter((x) => x.t >= t0 && x.t <= t1 && !isHidden(x) && x.host.w > 0)
  .map((x) => Math.hypot(x.prog.x - (x.host.x + dx), x.prog.y - (x.host.y + dy))));

/** One drag from a screen point by (mx, my); returns { down, up, dx, dy } in epoch ms and points. */
function dragBy(s, [x, y], [mx, my]) {
  const { dx, dy } = restOffset(s);
  const t = stamps(pointer("drag", Math.round(x), Math.round(y), Math.round(x + mx), Math.round(y + my), STEPS, STEP_MS));
  return { down: t.down, up: t.up, dx, dy };
}
const titlePoint = (s) => {
  const { host } = restOffset(s);
  return [host.x + host.w * 0.3, host.y + 12];
};
const cornerPoint = (s) => {
  const { host } = restOffset(s);
  return [host.x + host.w - 3, host.y + host.h - 3];
};

/** MD4: drags and resizes with ASAP front; trail, settle, helper CPU while moving and at rest. */
async function md4(s) {
  const drags = [];
  const resizes = [];
  const cpu = record("cpu", helperPid(), 50);
  guard();
  const samples = await trace(s.host.wid, s.prog.wid, async () => {
    for (let i = 0; i < 24; i++) {
      drags.push(dragBy(s, titlePoint(s), MOVES[i % MOVES.length]));
      await sleep(SETTLE_MS);
    }
    for (let i = 0; i < 10; i++) {
      resizes.push(dragBy(s, cornerPoint(s), i % 2 ? [-80, -60] : [80, 60]));
      await sleep(SETTLE_MS);
    }
  });
  const busy = (await cpu.stop()).trim().split("\n").map((l) => l.split(" ").map(Number))
    .filter(([t]) => t >= drags[0].down && t <= resizes.at(-1).up).map(([, p]) => p);
  const idleRun = record("cpu", helperPid(), 50);
  await sleep(5000);
  const idle = (await idleRun.stop()).trim().split("\n").map((l) => Number(l.split(" ")[1])).filter(Number.isFinite);
  const judge = (list, name) => {
    const trail = list.map((d) => trailMax(samples, d.down, d.up, d.dx, d.dy));
    const settle = list.map((d) => msUntil(samples, d.up, alignedTo(d.dx, d.dy)) ?? Infinity);
    return [
      verdictRow("MD4", `${name}_trail_px`, trail, { p95Max: 24, minN: list.length }),
      verdictRow("MD4", `${name}_aligned_after_release_ms`, settle, { p95Max: 50, minN: list.length }, settle.filter((v) => v === Infinity).length),
    ];
  };
  return [
    ...judge(drags, "drag"),
    ...judge(resizes, "resize"),
    verdictRow("MD4", "helper_cpu_moving_pct", busy, { p95Max: 25, minN: 20 }),
    verdictRow("MD4", "helper_cpu_idle_pct", idle, { maxMax: 0, minN: 50 }),
    skipRow("MD4", "will_move_log", "manual: `log stream --predicate 'process == \"ASAP\"'` during one drag; look for will-move and \"Window move completed without beginning\""),
  ];
}

/** MD27: the program front, then the host's title bar dragged; also a tab switch mid-drag. */
async function md27(s) {
  const drags = [];
  const hides = [];
  let hideOutsideDrag = 0;
  guard();
  const samples = await trace(s.host.wid, s.prog.wid, async () => {
    for (let i = 0; i < N; i++) {
      stamps(pointer("click", ...s.inside().map(Math.round)));
      await sleep(250);
      drags.push(dragBy(s, titlePoint(s), MOVES[i % MOVES.length]));
      await sleep(SETTLE_MS);
    }
    for (let i = 0; i < N; i++) {
      const [x, y] = titlePoint(s);
      const [mx, my] = MOVES[i % MOVES.length];
      const drag = pointerAsync("drag", Math.round(x), Math.round(y), Math.round(x + mx), Math.round(y + my), 60, STEP_MS);
      // osascript starts in about 150 ms; 350 ms lands inside the 480 ms drag (checked below).
      await sleep(350);
      const tHide = Date.now();
      await s.place(null);
      const t = stamps(await drag);
      if (tHide < t.down || tHide > t.up) hideOutsideDrag++;
      else hides.push(tHide);
      await s.place(s.rect);
      await sleep(SETTLE_MS);
    }
  });
  const covered = drags.map((d) => Math.max(0, ...coveredRuns(samples, d.down, d.up + SETTLE_MS)));
  const coveredMisses = drags.filter((d) => endsCovered(samples, d.up + SETTLE_MS)).length;
  const trail = drags.map((d) => trailMax(samples, d.down, d.up, d.dx, d.dy));
  const hideMs = hides.map((t) => msUntil(samples, t, isHidden) ?? Infinity);
  return [
    verdictRow("MD27", "program_front_covered_ms", covered, { p95Max: 50, minN: 20 }, coveredMisses),
    verdictRow("MD27", "program_front_trail_px", trail, { p95Max: 24, minN: 20 }),
    verdictRow("MD27", "mid_drag_hide_ms", hideMs, { p95Max: 30, minN: 20 }, hideMs.filter((v) => v === Infinity).length),
    ...(hideOutsideDrag ? [skipRow("MD27", "mid_drag_hide_timing", `${hideOutsideDrag} hide(s) fell outside the drag and were not counted`)] : []),
  ];
}

const rows = [];
const s = await dockSession(page, copyPid);
try {
  guard();
  await s.open();
  rows.push(...await md4(s), ...await md27(s));
  await s.close();
  process.kill(s.prog.pid, "SIGTERM");
} finally {
  await s.cleanup().catch(() => {});
  page.close();
  releaseGuard();
}
process.exitCode = report("cases-follow", rows);
