// Apps OS device-side health scheduler (/mnt/storage/dlesieur/research/rulings/apps-os.md AO21).
// Inject every time source, randomness and probes to keep scheduling pure and testable
// without Electron or network access.

// Caveat: two slow endpoints can delay checks for the entire queue.
const MAX_ACTIVE = 2;
// Caveat: a brief outage between checks may go unnoticed.
const MIN_INTERVAL_MS = 60_000;
// Caveat: slow but reachable endpoints can appear unavailable.
const PROBE_TIMEOUT_MS = 5_000;
// Caveat: recovery can go unnoticed for nearly fifteen minutes.
const MAX_DELAY_MS = 900_000;
// Caveat: transient failures spread over three checks can still mark an app down.
const DOWN_AFTER = 3;

function createQueue() {
  const heap = [];
  // The tracking map points directly at these nodes, including their current index.
  function swap(i, j) {
    [heap[i], heap[j]] = [heap[j], heap[i]];
    heap[i].index = i;
    heap[j].index = j;
  }

  function rise(i) {
    while (i > 0) {
      const parent = Math.floor((i - 1) / 2);
      if (heap[parent].due <= heap[i].due) break;
      swap(i, parent);
      i = parent;
    }
  }

  function sink(i) {
    while (2 * i + 1 < heap.length) {
      let child = 2 * i + 1;
      if (heap[child + 1]?.due < heap[child].due) child++;
      if (heap[i].due <= heap[child].due) break;
      swap(i, child);
      i = child;
    }
  }

  function remove(node) {
    const i = node.index;
    if (i < 0) return;
    swap(i, heap.length - 1);
    heap.pop();
    node.index = -1;
    if (i === heap.length) return;
    if (heap[i].due < heap[Math.floor((i - 1) / 2)]?.due) rise(i);
    else sink(i);
  }

  function push(node) {
    node.index = heap.length;
    heap.push(node);
    rise(node.index);
  }

  return { push, remove, first: () => heap[0] };
}

function delay(failures, random) {
  if (!failures) return MIN_INTERVAL_MS;
  const ceiling = Math.min(MAX_DELAY_MS, MIN_INTERVAL_MS * 2 ** failures);
  return Math.max(MIN_INTERVAL_MS, random() * ceiling);
}

class Scheduler {
  queue = createQueue();
  tracked = new Map();
  active = new Set();
  // Caveat: recent starts survive untracking until the next track or dispatch prunes them.
  cooldown = new Map();
  paused = false;
  dispatching = false;
  armed = Infinity;

  constructor({ probe, onResult, now, setTimer, clearTimer, random }) {
    Object.assign(this, { probe, onResult, now, setTimer, clearTimer, random });
  }

  prune(time) {
    for (const [key, until] of this.cooldown) {
      if (until > time) break;
      this.cooldown.delete(key);
    }
  }

  arm() {
    if (this.dispatching) return;
    let next = Infinity;
    if (!this.paused && this.active.size < MAX_ACTIVE) next = this.queue.first()?.due ?? Infinity;
    for (const job of this.active) next = Math.min(next, job.deadline);
    if (next === this.armed) return;
    if (this.armed !== Infinity) this.clearTimer(this.timer);
    this.armed = next;
    if (next !== Infinity) this.timer = this.setTimer(() => this.tick(), Math.max(0, next - this.now()));
  }

  finish(job, success, detail) {
    // A late resolution after abort must never consume another slot or publish twice.
    if (!this.active.delete(job)) return;
    const { node, start } = job;
    if (this.tracked.get(node.key) === node) {
      const time = this.now();
      node.failures = success ? 0 : node.failures + 1;
      if (success) node.state = "up";
      else if (node.failures >= DOWN_AFTER) node.state = "down";
      node.due = time + delay(node.failures, this.random);
      this.queue.push(node);
      this.onResult(node.key, {
        state: node.state, latencyMs: time - start, failures: node.failures, detail,
      });
    }
    this.arm();
  }

  async run(job) {
    let detail;
    try {
      detail = await this.probe(job.node.key, job.controller.signal);
    } catch {
      this.finish(job, false);
      return;
    }
    this.finish(job, detail !== false && detail?.ok !== false, detail);
  }

  tick() {
    this.dispatching = true;
    this.armed = Infinity;
    for (const job of this.active) {
      if (job.deadline > this.now()) continue;
      job.controller.abort();
      this.finish(job, false);
    }
    while (!this.paused && this.active.size < MAX_ACTIVE) {
      const node = this.queue.first();
      const start = this.now();
      if (!node || node.due > start) break;
      this.queue.remove(node);
      this.prune(start);
      // Map.set preserves insertion order, but prune stops at the first live cooldown.
      this.cooldown.delete(node.key);
      this.cooldown.set(node.key, start + MIN_INTERVAL_MS);
      const job = { node, start, deadline: start + PROBE_TIMEOUT_MS, controller: new AbortController() };
      this.active.add(job);
      void this.run(job);
    }
    this.dispatching = false;
    this.arm();
  }

  track(key) {
    if (this.tracked.has(key)) return;
    const time = this.now();
    this.prune(time);
    const node = { key, due: this.cooldown.get(key) ?? time, state: "unknown", failures: 0 };
    this.tracked.set(key, node);
    this.queue.push(node);
    this.arm();
  }

  untrack(key) {
    const node = this.tracked.get(key);
    if (!node) return;
    this.tracked.delete(key);
    this.queue.remove(node);
    this.arm();
  }

  setPaused(value) {
    this.paused = value;
    this.arm();
  }
}

export function createHealthScheduler(options) {
  const scheduler = new Scheduler(options);
  return {
    track: (key) => scheduler.track(key),
    untrack: (key) => scheduler.untrack(key),
    pause: () => scheduler.setPaused(true),
    resume: () => scheduler.setPaused(false),
    stateOf: (key) => scheduler.tracked.get(key)?.state,
    size: () => scheduler.tracked.size,
  };
}
