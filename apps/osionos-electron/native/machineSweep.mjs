// The route sweep of one machine (ruling machines-ssh "Sweep and deadline design", DESIGN §4.3):
// routes are dialed in stored order and the first to answer the SFTP VERSION carries the link.
// It never runs inside an op; the link starts it in the background and an op only waits on state.
// Caveat: "at most 3 in flight" and "6 routes bounded at 2.5 + 8 = 10.5 s" cannot both hold when
// every route stalls: the 4th route starts only when the 1st is killed at 8 s, so 6 stalled routes
// end at 17 s, not 10.5 s. The cap is kept (it bounds children and sockets); ops are unaffected
// because they wait at most 5 s on the link, never on the sweep.

// Caveat: fixed delays. A route that needs more than 8 s to reach VERSION (satellite link, a
// server doing slow reverse DNS) is always killed: under-connects, never hangs. A preferred route
// answering more than 1.5 s after a fallback loses to it until the next sweep.
export const SWEEP_LIMITS = Object.freeze({ stagger: 500, inFlight: 3, versionWait: 8000, grace: 1500 });

// Most telling first. key-changed ends a sweep the moment any route reports it.
// Caveat: a LAN address reused by another host turns the whole machine key-changed even when its
// VPN route would verify (over-refusal, the safe direction: the pin is never bypassed).
const FAILURE_RANK = ["offline", "no-ssh", "no-sftp", "needs-key", "key-changed"];
const worse = (a, b) => (FAILURE_RANK.indexOf(b) > FAILURE_RANK.indexOf(a) ? b : a);

/**
 * `attempt(route, index)` returns `{ outcome, kill }`, where `outcome` resolves to `{ ready: true }`
 * or `{ state }`. `done` resolves to `{ attempt, route, index }` for the winner or `{ state }`.
 */
export function sweepRoutes({ routes, attempt, timers, limits = SWEEP_LIMITS }) {
  const slots = routes.map((route, index) => ({ route, index, status: "waiting" }));
  const owned = new Set();
  let resolveDone;
  const done = new Promise((resolve) => { resolveDone = resolve; });
  let finished = false;
  let nextIndex = 0;
  let lastLaunch = -Infinity;
  let launchTimer = null;

  const later = (ms, fn) => {
    const id = timers.setTimeout(() => { owned.delete(id); fn(); }, ms);
    owned.add(id);
    return id;
  };
  const drop = (id) => { if (id !== null) { timers.clearTimeout(id); owned.delete(id); } };
  const finish = (result, winner = null) => {
    if (finished) return;
    finished = true;
    for (const id of owned) timers.clearTimeout(id);
    owned.clear();
    for (const slot of slots) if (slot.handle && slot !== winner) slot.handle.kill();
    resolveDone(result);
  };

  const lowestReady = () => slots.find((slot) => slot.status === "ready");
  const settleIfOver = () => {
    if (nextIndex < slots.length || !slots.every((slot) => slot.status === "failed")) return;
    finish({ state: slots.reduce((state, slot) => worse(state, slot.state), "offline") });
  };
  const pickWinner = () => {
    const best = lowestReady();
    if (!best) return;
    const earlierPending = slots.slice(0, best.index).some((slot) => slot.status !== "failed");
    const graceOver = slots.some((slot) => slot.status === "ready" && timers.now() >= slot.readyAt + limits.grace);
    if (!earlierPending || graceOver) finish({ attempt: best.handle, route: best.route, index: best.index }, best);
  };

  const fail = (slot, state) => {
    if (finished || slot.status === "failed") return;
    drop(slot.killTimer);
    slot.status = "failed";
    slot.state = state;
    slot.handle.kill();
    if (state === "key-changed") return finish({ state });
    pickWinner();
    launchNext();
    return settleIfOver();
  };
  const onReady = (slot) => {
    if (finished || slot.status !== "running") return;
    drop(slot.killTimer);
    slot.status = "ready";
    slot.readyAt = timers.now();
    later(limits.grace, pickWinner);
    pickWinner();
  };
  const launch = (slot) => {
    lastLaunch = timers.now();
    slot.status = "running";
    slot.handle = attempt(slot.route, slot.index);
    slot.killTimer = later(limits.versionWait, () => fail(slot, "offline"));
    Promise.resolve(slot.handle.outcome).then(
      (outcome) => (outcome?.ready ? onReady(slot) : fail(slot, outcome?.state ?? "offline")),
      () => fail(slot, "offline"),
    );
  };
  // A route after a ready one can never win, so it is not dialed.
  function launchNext() {
    if (finished || launchTimer !== null || nextIndex >= slots.length) return;
    const ready = lowestReady();
    if (ready && ready.index < nextIndex) return;
    if (slots.filter((slot) => slot.status === "running" || slot.status === "ready").length >= limits.inFlight) return;
    const wait = lastLaunch + limits.stagger - timers.now();
    if (wait > 0) {
      launchTimer = later(wait, () => { launchTimer = null; launchNext(); });
      return;
    }
    launch(slots[nextIndex]);
    nextIndex += 1;
    launchNext();
  }

  if (!slots.length) finish({ state: "offline" });
  launchNext();
  return { done, cancel: () => finish({ state: "offline", cancelled: true }) };
}
