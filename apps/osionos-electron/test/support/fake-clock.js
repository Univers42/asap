"use strict";
// A manual clock with the `{ now, setTimeout, clearTimeout }` shape the machine link takes, so the
// sweep's 500 ms / 8 s / 1.5 s schedule is asserted to the millisecond without waiting for it.

// Stream events and promise chains settle across several turns; ten setImmediate turns let a
// fake child's data reach the SFTP client and its reply come back before the next timer fires.
const flush = async () => { for (let i = 0; i < 10; i += 1) await new Promise(setImmediate); };

function createFakeClock(start = 0) {
  let now = start;
  let nextId = 0;
  const timers = new Map();
  const earliestDue = (end) => {
    let due = null;
    for (const [id, timer] of timers) if (timer.at <= end && (!due || timer.at < due.at || (timer.at === due.at && id < due.id))) due = { id, ...timer };
    return due;
  };
  return {
    now: () => now,
    setTimeout(fn, ms) {
      nextId += 1;
      timers.set(nextId, { at: now + Math.max(0, ms), fn });
      return nextId;
    },
    clearTimeout(id) { timers.delete(id); },
    /** Move time forward by `ms`, firing every timer due on the way in time order. */
    async advance(ms) {
      const end = now + ms;
      await flush();
      for (let due = earliestDue(end); due; due = earliestDue(end)) {
        timers.delete(due.id);
        now = due.at;
        due.fn();
        await flush();
      }
      now = end;
      await flush();
    },
    pending: () => timers.size,
  };
}

module.exports = { createFakeClock, flush };
