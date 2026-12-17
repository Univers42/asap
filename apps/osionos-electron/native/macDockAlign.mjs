// MD20: a docked program not aligned 500 ms after the host's last move is hidden and re-docked;
// after 3 misses in a row it is undocked with a line. One timer while the host moves, none idle
// (MD19).

// Caveat: 500 ms is the ruling's F7 tail, counted from the last move event main saw; a drag whose
// last event arrives late is checked late, never early.
export const ALIGN_MS = 500;
export const MISS_LIMIT = 3;
// Caveat: AX positions are whole points, so 1 pt is the tolerance. Only the position is compared:
// a fixed-size program refuses the size (MD11), so a program that resizes itself is not a miss.
export const ALIGN_PT = 1;

export const isAligned = (frame, want, tolerance = ALIGN_PT) =>
  Boolean(frame) && Math.abs(frame.x - want.x) <= tolerance && Math.abs(frame.y - want.y) <= tolerance;

/**
 * deps: { timers: {setTimeout, clearTimeout}, check() → Promise<boolean>, onResult(result) } with
 * result "aligned", "redock" or "undock". moved() restarts the wait; stop() drops it.
 */
export function createAlignWatch({ timers, check, onResult, alignMs = ALIGN_MS, limit = MISS_LIMIT }) {
  let timer = null;
  let misses = 0;
  let round = 0;

  async function fire(mine) {
    timer = null;
    let ok = false;
    try {
      ok = await check();
    } catch {
      ok = false;
    }
    if (mine !== round) return;
    if (ok) { misses = 0; onResult("aligned"); return; }
    misses += 1;
    if (misses >= limit) { misses = 0; onResult("undock"); return; }
    onResult("redock");
  }

  return {
    moved() {
      if (timer) timers.clearTimeout(timer);
      const mine = ++round;
      timer = timers.setTimeout(() => void fire(mine), alignMs);
    },
    stop() {
      if (timer) timers.clearTimeout(timer);
      timer = null;
      round += 1;
      misses = 0;
    },
    pending: () => timer !== null,
  };
}
