// Which window of a launched program gets docked (devil ruling S10 MD8, MD10; re-rule MDR1–MDR7):
// the launched pid only, its AX frame equal to exactly one layer-0 window-server entry of that pid,
// never read on the first moment after a launch or an AX set, and bound only once two reads at
// least CONFIRM_MS apart saw the same window (MDR2). A program with more than one standard window
// is not docked.

// Caveat: read times from the spike (55/60 "none" with no wait); without a launch schedule an app
// that draws its first window later than the last read is left undocked with a line.
export const READ_AT_MS = [30, 60, 120];
// MDR1, MDR7: after a launch the reads go on while the program is still starting (AX answers "cannot
// complete" until the app is up: ~346 ms for a cold Calculator, macOS 27.2.1, 2026-12-18). The clock
// is the caller's: untilMs counts from the `open -a` call.
// Caveat: a first window later than untilMs (a first launch, a Gatekeeper check, an iCloud open
// panel) stays undocked with a line; a splash that holds still for CONFIRM_MS is docked as the
// splash until it closes and MDR4 undocks it.
export const AFTER_LAUNCH = Object.freeze({ everyMs: 100, untilMs: 10_000 });
// MDR2: a window seen twice this far apart, unchanged, is not a flash.
export const CONFIRM_MS = 100;
const STILL_STARTING = new Set(["none", "not_ready"]);
const FINAL = new Set(["two_windows", "ambiguous", "pid_not_allowed", "no_ax", "not_trusted", "dead"]);

// The standard windows of one `windows` reply; dialogs and sheets are left out (MD10).
export const standardWindows = (reply) => (reply && Array.isArray(reply.wins) ? reply.wins.filter((w) => w.std) : []);

// One read: "ok" with the window, or why not. "two_windows" and "ambiguous" end the match at once.
export function judgeWindows(reply) {
  if (!reply || reply.err) return { why: (reply && reply.err) || "no_reply", code: reply ? reply.code : undefined };
  const std = standardWindows(reply);
  if (std.length > 1) return { why: "two_windows" };
  if (std.length === 0) return { why: "none" };
  const [win] = std;
  if (win.why === "ambiguous") return { why: "ambiguous" };
  if (win.why !== "ok" || !win.n) return { why: "none" };
  const f = win.frame || {};
  return { why: "ok", win, key: [win.i, win.n, f.x, f.y, f.w, f.h, std.length].join(":") };
}

// The next scheduled read after `at`: the next of readAt, then (after a launch, while the program is
// still starting) every then.everyMs up to then.untilMs; null when the schedule is over.
function nextRead(at, readAt, then, why) {
  const next = readAt.find((t) => t > at);
  if (next !== undefined) return next;
  if (!then || !STILL_STARTING.has(why) || at >= then.untilMs) return null;
  return Math.min(at + then.everyMs, then.untilMs);
}

const fail = (why, code) => (code === undefined ? { ok: false, why } : { ok: false, why, code });

// Binds the one window it finds. Answers { ok: true, index, n, frame } or { ok: false, why, code? }.
// `cancelled()` is asked before and after every wait (MDR3): a cancelled match binds nothing.
export async function matchWindow({ request, pid, wait, readAt = READ_AT_MS, then = null, cancelled = () => false }) {
  let waited = 0;
  let at = readAt[0];
  let seen = null;
  let last;
  for (;;) {
    if (cancelled()) return { ok: false, why: "cancelled" };
    await wait(at - waited);
    waited = at;
    if (cancelled()) return { ok: false, why: "cancelled" };
    let reply;
    try { reply = await request("windows", [pid]); } catch { return { ok: false, why: "dead" }; }
    last = judgeWindows(reply);
    if (FINAL.has(last.why)) return fail(last.why, last.code);
    if (last.why === "ok" && seen === last.key) break;
    // MDR2: the confirming read is the very next one, CONFIRM_MS later, even past the schedule.
    seen = last.why === "ok" ? last.key : null;
    const next = seen ? at + CONFIRM_MS : nextRead(at, readAt, then, last.why);
    if (next === null) return fail(last.why, last.code);
    at = next;
  }
  let bound;
  try { bound = await request("bind", [pid, last.win.i]); } catch { return { ok: false, why: "dead" }; }
  if (!bound || bound.err || !bound.frame) return { ok: false, why: (bound && bound.err) || "no_window" };
  return { ok: true, index: last.win.i, n: last.win.n, frame: bound.frame };
}
