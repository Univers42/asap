import { performance } from "node:perf_hooks";
import { createHealthScheduler } from "../../native/healthSchedule.mjs";

const keys = Array.from({ length: 10_000 }, (_, i) => String(i));

async function measure() {
  let wake;
  let completed = 0;
  const scheduler = createHealthScheduler({
    now: () => 0,
    random: () => 0,
    setTimer(fn) { wake = fn; return fn; },
    clearTimer() { wake = undefined; },
    probe: async () => true,
    onResult() { completed++; },
  });

  let start = performance.now();
  for (const key of keys) scheduler.track(key);
  const track = performance.now() - start;

  let reschedule = 0;
  while (completed < keys.length) {
    wake();
    // Caveat: settling the batch includes the microtask hop and result callback.
    start = performance.now();
    await Promise.resolve();
    reschedule += performance.now() - start;
  }

  start = performance.now();
  for (const key of keys) scheduler.untrack(key);
  const untrack = performance.now() - start;
  return { track, reschedule, untrack };
}

const runs = [];
for (let i = 0; i < 5; i++) runs.push(await measure());
for (const op of ["track", "reschedule", "untrack"]) {
  const median = runs.map((run) => run[op]).sort((a, b) => a - b)[2];
  console.log(`${op} ${(median * 1000 / keys.length).toFixed(3)} µs/op`);
}
