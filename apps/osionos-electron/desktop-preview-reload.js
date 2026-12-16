"use strict";
// ADR 0112 HL6: the pace of a preview tab's live reload, keyed by its token. One reload runs at a
// time, a request during it (or inside the gap) replaces the one waiting trailing run, and starts are
// at least GAP_MS apart, so a save storm or a hostile renderer costs at most ~3 reloads a second.

const GAP_MS = 300;

/** request(key, run) asks for run() under the pace; drop(key) forgets a key (its tab closed). */
function createReloadGate({ timers = globalThis, now = Date.now, report = (error) => console.warn("preview reload failed:", error.message) } = {}) {
  const keys = new Map();

  function pump(key, state) {
    if (keys.get(key) !== state || state.running || state.timer || !state.next) return;
    const wait = state.last + GAP_MS - now();
    if (wait > 0) {
      state.timer = timers.setTimeout(() => { state.timer = null; pump(key, state); }, wait);
      return;
    }
    const run = state.next;
    state.next = null;
    state.running = true;
    state.last = now();
    const done = () => { state.running = false; pump(key, state); };
    Promise.resolve().then(run).catch(report).then(done);
  }

  return {
    request(key, run) {
      const state = keys.get(key) || { next: null, running: false, timer: null, last: -Infinity };
      keys.set(key, state);
      state.next = run;
      pump(key, state);
    },
    drop(key) {
      const state = keys.get(key);
      if (state?.timer) timers.clearTimeout(state.timer);
      keys.delete(key);
    },
  };
}

module.exports = { createReloadGate, GAP_MS };
