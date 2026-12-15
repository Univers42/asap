// ADR 0113 BF34, BF40: one FIFO preview lane per machine. A lane runs one task at a time, so the
// machine's previews (a page's assets, a top-level open, a download chunk) hold at most one of the
// link's limiter slots and the Explorer keeps the other. At most `maxWaiting` wait; past that the
// lane answers full (503 for an asset, busy for an open), never an unbounded queue.

const FULL = Symbol("lane-full");
const CANCELLED = Symbol("lane-cancelled");

const marked = (mark, message) => Object.assign(new Error(message), { [mark]: true });
const alive = () => false;

export function createPreviewLanes({ maxWaiting = 32 } = {}) {
  const lanes = new Map();

  function pump(machine) {
    const lane = lanes.get(machine);
    if (!lane || lane.running) return;
    const next = lane.waiting.shift();
    if (!next) { lanes.delete(machine); return; }
    if (next.dead()) { next.reject(marked(CANCELLED, "cancelled")); pump(machine); return; }
    lane.running = true;
    Promise.resolve().then(next.task).then(next.resolve, next.reject).finally(() => {
      lane.running = false;
      pump(machine);
    });
  }

  /** Runs `task()` in `machine`'s lane; `dead()` true skips it while it still waits (tab closed). */
  function inLane(machine, task, { dead = alive } = {}) {
    let lane = lanes.get(machine);
    if (!lane) { lane = { running: false, waiting: [] }; lanes.set(machine, lane); }
    const kept = [];
    for (const queued of lane.waiting) {
      if (queued.dead()) queued.reject(marked(CANCELLED, "cancelled")); else kept.push(queued);
    }
    lane.waiting = kept;
    if (lane.waiting.length >= maxWaiting) return Promise.reject(marked(FULL, "preview lane full"));
    return new Promise((resolve, reject) => {
      lane.waiting.push({ task, dead, resolve, reject });
      pump(machine);
    });
  }

  return {
    inLane,
    isLaneFull: (error) => Boolean(error?.[FULL]),
    isCancelled: (error) => Boolean(error?.[CANCELLED]),
  };
}
