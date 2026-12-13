// The route sweep of one machine (ruling machines-ssh "Sweep and deadline design", DESIGN §4.3):
// routes are dialed in stored order and the first to answer the SFTP VERSION carries the link.
// It never runs inside an op; the link starts it in the background and an op only waits on state.
// A pin mismatch fails its route only (machines-ssh Amendment 1, MS31): OpenSSH checks the pin
// during key exchange, before any key is offered, so a route that answers with another key has
// learnt nothing and the next route may still verify.
// Caveat: 3 in flight makes 6 stalled routes end at 17 s + 1.5 s grace (MS37), not sooner; the
// cap bounds children and sockets. Ops are unaffected: they wait at most 5 s on the link.

// Caveat: fixed delays. A route that needs more than 8 s to reach VERSION (satellite link, a
// server doing slow reverse DNS) is always killed: under-connects, never hangs. A preferred route
// answering more than 1.5 s after a fallback loses to it until the next sweep.
export const SWEEP_LIMITS = Object.freeze({ stagger: 500, inFlight: 3, versionWait: 8000, grace: 1500 });

// Least telling first. needs-key and no-sftp outrank key-changed because they prove some route
// verified the pin; no-ssh means nothing can dial at all.
const FAILURE_RANK = ["offline", "key-changed", "no-sftp", "needs-key", "no-ssh"];
const worse = (a, b) => (FAILURE_RANK.indexOf(b) > FAILURE_RANK.indexOf(a) ? b : a);

/**
 * `attempt(route, index)` returns `{ outcome, kill }`, where `outcome` resolves to `{ ready: true }`
 * or `{ state }`. `done` resolves to `{ attempt, route, index, mismatched }` for the winner or
 * `{ state, mismatched }`; `mismatched` lists the routes that answered with another host key.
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
    const mismatched = slots.filter((slot) => slot.state === "key-changed").map((slot) => slot.route);
    resolveDone({ ...result, mismatched });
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
