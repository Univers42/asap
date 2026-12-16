// Apps OS device-side health scheduler (ruling apps-os AO21).
// Inject every time source, randomness and probes to keep scheduling pure and testable
// without Electron or network access.

// The ruled limits, in one table a caller may override (a test, or a later re-rule).
export const HEALTH_LIMITS = Object.freeze({
  // Caveat: two slow endpoints can delay checks for the entire queue.
  maxActive: 2,
  // Caveat: a brief outage between checks may go unnoticed.
  minIntervalMs: 60_000,
  // Caveat: slow but reachable endpoints can appear unavailable.
  probeTimeoutMs: 5_000,
  // Caveat: recovery can go unnoticed for nearly fifteen minutes.
  maxDelayMs: 900_000,
  // Caveat: transient failures spread over three checks can still mark an app down, and one
  // failed first check (at start, or on a network that is not up yet) marks it down until the
  // next check answers.
  downAfter: 3,
});

// Earliest due first; among keys due together, the one checked longest ago, so keys that wait
// on one shared address take turns instead of starving one another.
const before = (a, b) => a.due < b.due || (a.due === b.due && a.served < b.served);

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
      if (!before(heap[i], heap[parent])) break;
      swap(i, parent);
      i = parent;
    }
  }

  function sink(i) {
    while (2 * i + 1 < heap.length) {
      let child = 2 * i + 1;
      if (heap[child + 1] && before(heap[child + 1], heap[child])) child++;
      if (!before(heap[child], heap[i])) break;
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
    const parent = heap[Math.floor((i - 1) / 2)];
    if (parent && before(heap[i], parent)) rise(i);
    else sink(i);
  }

  function push(node) {
    node.index = heap.length;
    heap.push(node);
    rise(node.index);
  }

  return { push, remove, first: () => heap[0] };
}

function delay(failures, random, { minIntervalMs, maxDelayMs }) {
  if (!failures) return minIntervalMs;
  const ceiling = Math.min(maxDelayMs, minIntervalMs * 2 ** failures);
  return Math.max(minIntervalMs, random() * ceiling);
}

class Scheduler {
  queue = createQueue();
  tracked = new Map();
  active = new Set();
  // By address, so several keys that share one address share its interval (AO21).
  // Caveat: recent starts survive untracking until the next track or dispatch prunes them.
  cooldown = new Map();
  paused = false;
  dispatching = false;
  armed = Infinity;

  // addressOf(key): what a key's check is sent to. Keys with one address are checked one per
  // interval between them. Caveat: N apps on one address are each checked every N intervals.
  constructor({ probe, onResult, addressOf = (key) => key, now = Date.now, setTimer = setTimeout, clearTimer = clearTimeout, random = Math.random, limits = {} }) {
    Object.assign(this, { probe, onResult, addressOf, now, setTimer, clearTimer, random, limits: { ...HEALTH_LIMITS, ...limits } });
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
    if (!this.paused && this.active.size < this.limits.maxActive) next = this.queue.first()?.due ?? Infinity;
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
      // downAfter keeps an app that was answering from flapping on one missed check. An address
      // never seen answering has nothing to keep: its first miss is the answer.
      if (success) node.state = "up";
      else if (node.state === "unknown" || node.failures >= this.limits.downAfter) node.state = "down";
      node.due = time + delay(node.failures, this.random, this.limits);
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
    while (!this.paused && this.active.size < this.limits.maxActive) {
      const node = this.queue.first();
      const start = this.now();
      if (!node || node.due > start) break;
      this.queue.remove(node);
      this.prune(start);
      const address = this.addressOf(node.key);
      const free = this.cooldown.get(address);
      if (free > start) {
        // Another key was just sent to this address: this one waits for the address, not in line.
        node.due = free;
        this.queue.push(node);
        continue;
      }
      // Map.set preserves insertion order, but prune stops at the first live cooldown.
      this.cooldown.delete(address);
      this.cooldown.set(address, start + this.limits.minIntervalMs);
      node.served = start;
      const job = { node, start, deadline: start + this.limits.probeTimeoutMs, controller: new AbortController() };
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
    const node = { key, due: this.cooldown.get(this.addressOf(key)) ?? time, served: -1, state: "unknown", failures: 0 };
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
