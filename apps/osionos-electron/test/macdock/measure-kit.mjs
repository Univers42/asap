// Pure arithmetic of the macOS docking measurement pass (ruling S10, MD22): oracle traces in,
// one verdict line per budget out. No I/O, so Linux CI tests it (test/mac-dock-measure-kit.test.js).
// Caveat: every time and bound comes from ./oracle's window-server samples (about 1 ms apart, no
// pixels). A state shorter than one poll plus one list call is never seen, so a covered flip or a
// misplaced frame that short reads as absent: covered and trail numbers are lower bounds.

/** Nearest-rank quantile of an ascending list. */
export function quantile(sorted, p) {
  if (!sorted.length) return NaN;
  return sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil(p * sorted.length) - 1))];
}

export function stats(values) {
  const s = values.filter(Number.isFinite).sort((a, b) => a - b);
  return { n: s.length, p50: quantile(s, 0.5), p95: quantile(s, 0.95), max: s.length ? s[s.length - 1] : NaN };
}

/** Oracle `poll` lines: "epochMs covered hx hy hw hh px py pw ph"; anything else is dropped. */
export function parseTrace(text) {
  const samples = [];
  for (const line of text.split("\n")) {
    const v = line.trim().split(/\s+/).map(Number);
    if (v.length !== 10 || v.some((n) => !Number.isFinite(n))) continue;
    samples.push({ t: v[0], covered: v[1] === 1, host: { x: v[2], y: v[3], w: v[4], h: v[5] }, prog: { x: v[6], y: v[7], w: v[8], h: v[9] } });
  }
  return samples;
}

/** The sample in force at time t (the last one at or before t), or null before the first. */
function stateAt(samples, t) {
  let found = null;
  for (const s of samples) {
    if (s.t > t) break;
    found = s;
  }
  return found;
}

/** Each covered run inside [t0, t1], clipped to the window; a run lasts until the next sample. */
export function coveredRuns(samples, t0, t1) {
  const runs = [];
  let start = null;
  const at = stateAt(samples, t0);
  if (at?.covered) start = t0;
  for (const s of samples) {
    if (s.t <= t0) continue;
    if (s.t > t1) break;
    if (s.covered && start === null) start = s.t;
    if (!s.covered && start !== null) { runs.push(s.t - start); start = null; }
  }
  if (start !== null) runs.push(t1 - start);
  return runs;
}

/** Covered for the whole tail of the window = the order never came back: one miss. */
export function endsCovered(samples, t1) {
  return Boolean(stateAt(samples, t1)?.covered);
}

/** Ms from t until the first state (the one in force at t included) that passes, or null. */
export function msUntil(samples, t, pass) {
  const at = stateAt(samples, t);
  if (at && pass(at)) return 0;
  for (const s of samples) if (s.t > t && pass(s)) return s.t - t;
  return null;
}

export const isHidden = (s) => s.prog.w === 0 && s.prog.h === 0;

export function isAt(frame, tolerance = 1) {
  return (s) => ["x", "y", "w", "h"].every((k) => Math.abs(s.prog[k] - frame[k]) <= tolerance);
}

/** Distance in points between the program's origin and host origin + (dx, dy), per visible sample. */
export function trailPx(samples, t0, t1, dx, dy) {
  return samples
    .filter((s) => s.t >= t0 && s.t <= t1 && !isHidden(s) && s.host.w > 0)
    .map((s) => Math.hypot(s.prog.x - (s.host.x + dx), s.prog.y - (s.host.y + dy)));
}

/** MD7: the oracle `state` lines that differ, as "-before" / "+after" pairs. */
export function stateDiff(before, after) {
  const a = new Set(before.split("\n").filter(Boolean));
  const b = new Set(after.split("\n").filter(Boolean));
  return [...[...a].filter((l) => !b.has(l)).map((l) => `-${l}`), ...[...b].filter((l) => !a.has(l)).map((l) => `+${l}`)];
}

/** Seeded PRNG (mulberry32) so a fuzz run is replayed from its printed seed. */
export function seededRandom(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const FUZZ_COMMANDS = ["ping", "allow", "drop", "trust", "windows", "bind", "frame", "set", "order", "hide", "unhide", "hidden", "follow", "unfollow", "quit", "", "eval", "AXPress"];
const FUZZ_VALUES = ["NaN", "-1", "0", "1e309", "-1e309", "99999999999999999999", "Infinity", "0x10", "1.5", "", " ", "null", "\"x\"", "-0", "4294967296", "2147483648"];

/**
 * MD25: one helper input line mixing valid calls with NaN, huge, negative, closed-window and
 * exited-pid values. `known` = { pids, windows } that are real on the machine running the fuzz.
 */
export function fuzzLine(random, id, known) {
  const pick = (list) => list[Math.floor(random() * list.length)];
  const command = pick(FUZZ_COMMANDS);
  const head = random() < 0.05 ? pick(["", "x", "-3", "1e3"]) : String(id);
  // The fuzz runs on the owner's Mac: a random pid let through `allow` could hide or move a real
  // app, and `trust prompt` opens a system box. Both stay on the known test program.
  if (command === "allow") return [head, command, String(known.pids.length ? pick(known.pids) : 0)].join(" ");
  if (command === "trust") return [head, command, "check"].join(" ");
  const count = Math.floor(random() * 6);
  const args = [];
  for (let i = 0; i < count; i++) {
    const r = random();
    if (r < 0.3 && known.pids.length) args.push(String(pick(known.pids)));
    else if (r < 0.45 && known.windows.length) args.push(String(pick(known.windows)));
    else if (r < 0.7) args.push(String(Math.round((random() - 0.5) * 4000)));
    else args.push(pick(FUZZ_VALUES));
  }
  return [head, command, ...args].join(" ");
}

const fixed = (n) => (Number.isFinite(n) ? n.toFixed(2) : "NaN");

/**
 * One committed-log line (MD22): name, N, p50, p95, max, misses and the budget it was judged by.
 * budget = { p95Max?, maxMax?, minN, maxMisses? }; too few samples is a FAIL, never a pass.
 */
export function verdictRow(md, name, values, budget, misses = 0) {
  const s = stats(values);
  const why = [];
  if (s.n < budget.minN) why.push(`n<${budget.minN}`);
  if (budget.p95Max !== undefined && !(s.p95 <= budget.p95Max)) why.push(`p95>${budget.p95Max}`);
  if (budget.maxMax !== undefined && !(s.max <= budget.maxMax)) why.push(`max>${budget.maxMax}`);
  if (misses > (budget.maxMisses ?? 0)) why.push(`misses>${budget.maxMisses ?? 0}`);
  const ok = why.length === 0;
  const line = `${md} ${name} n=${s.n} p50=${fixed(s.p50)} p95=${fixed(s.p95)} max=${fixed(s.max)} misses=${misses} ${ok ? "PASS" : `FAIL ${why.join(",")}`}`;
  return { ok, line };
}

/** A count-only check (MD7, MD8, MD25 crashes): pass when observed <= allowed and n is enough. */
export function countRow(md, name, n, minN, observed, allowed = 0) {
  const why = [];
  if (n < minN) why.push(`n<${minN}`);
  if (observed > allowed) why.push(`count>${allowed}`);
  const ok = why.length === 0;
  return { ok, line: `${md} ${name} n=${n} count=${observed} ${ok ? "PASS" : `FAIL ${why.join(",")}`}` };
}

/** A check the pass could not run: printed, never counted as green. */
export const skipRow = (md, name, reason) => ({ ok: false, skipped: true, line: `${md} ${name} SKIP ${reason}` });
