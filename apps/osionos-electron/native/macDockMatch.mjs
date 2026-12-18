// Which window of a launched program gets docked (devil ruling S10 MD8, MD10): the launched pid
// only, its AX frame equal to exactly one layer-0 window-server entry of that pid, never read on
// the first moment after a launch or an AX set. A program with more than one standard window is
// not docked.

// Caveat: read times after the launch or the set, from the spike (55/60 "none" with no wait); an
// app that draws its first window later than the last read is left undocked with a line.
export const READ_AT_MS = [30, 60, 120];
// After a launch the reads go on while the program is still starting: AX answers "cannot complete"
// until the app is up (~346 ms for a cold Calculator, macOS 27.2.1, 2026-12-18), well after 120 ms.
// Caveat: a program whose first window comes later than untilMs is left undocked with a line; one
// whose first standard window is a splash or picker is docked as that window (MD10 handles a second).
export const AFTER_LAUNCH = Object.freeze({ everyMs: 100, untilMs: 10_000 });
const STILL_STARTING = new Set(["none", "not_ready"]);

// The standard windows of one `windows` reply; dialogs and sheets are left out (MD10).
export const standardWindows = (reply) => (reply && Array.isArray(reply.wins) ? reply.wins.filter((w) => w.std) : []);

// One read: "ok" with the window, or why not. "two_windows" and "ambiguous" end the match at once.
export function judgeWindows(reply) {
  if (!reply || reply.err) return { why: (reply && reply.err) || "no_reply" };
  const std = standardWindows(reply);
  if (std.length > 1) return { why: "two_windows" };
  if (std.length === 0) return { why: "none" };
  const [win] = std;
  if (win.why === "ambiguous") return { why: "ambiguous" };
  if (win.why !== "ok" || !win.n) return { why: "none" };
  return { why: "ok", win };
}

const FINAL = new Set(["two_windows", "ambiguous", "pid_not_allowed", "no_ax", "not_trusted", "dead"]);

// The read times: readAt, then with `then` every then.everyMs up to then.untilMs.
function* readTimes(readAt, then) {
  yield* readAt;
  if (!then) return;
  for (let at = readAt[readAt.length - 1] + then.everyMs; at < then.untilMs + then.everyMs; at += then.everyMs) yield Math.min(at, then.untilMs);
}

// Reads at READ_AT_MS after the call (the launch or the last set), and after a launch (`then`) for as long
// as the program is still starting, and binds the one window it finds. Answers
// { ok: true, index, n, frame } or { ok: false, why }.
export async function matchWindow({ request, pid, wait, readAt = READ_AT_MS, then = null }) {
  let waited = 0;
  let last = { why: "none" };
  for (const at of readTimes(readAt, then)) {
    if (at > readAt[readAt.length - 1] && !STILL_STARTING.has(last.why)) break;
    await wait(at - waited);
    waited = at;
    let reply;
    try { reply = await request("windows", [pid]); } catch { return { ok: false, why: "dead" }; }
    last = judgeWindows(reply);
    if (last.why === "ok") break;
    if (FINAL.has(last.why)) return { ok: false, why: last.why };
  }
  if (last.why !== "ok") return { ok: false, why: last.why };
  let bound;
  try { bound = await request("bind", [pid, last.win.i]); } catch { return { ok: false, why: "dead" }; }
  if (!bound || bound.err || !bound.frame) return { ok: false, why: (bound && bound.err) || "no_window" };
  return { ok: true, index: last.win.i, n: last.win.n, frame: bound.frame };
}
