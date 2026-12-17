// Keeping ASAP's window directly below a docked program (devil ruling S10 MD5, MD6, MD7). A
// trigger (host focus, app did-become-active, a mouse press or release in the host) opens one
// watch that re-lists the window order every few ms; a trigger during an open watch only extends
// it. Timers exist only while a watch is open. The order itself touches ASAP's window only:
// `moveAbove` puts the host directly above the window below the program, which is the program's
// own place minus one, so no other app's window moves.

// Caveat: a program that comes front later than WATCH_MS after the last trigger (a slow app
// activating on its own) stays over a host that should cover it until the next trigger.
export const WATCH_MS = 300;
// Caveat: the window list is re-read this often; a raise between two reads shows the host over the
// program for up to this long.
export const EVERY_MS = 8;

// What one order reply asks for. Only window numbers from the helper's reply, never a window from
// a layer above 0 (the helper never returns one).
export function orderTarget(reply) {
  if (!reply || reply.err) return { action: "relist" };
  if (!reply.host) return { action: "host_away" };
  if (!reply.prog) return { action: "none" };
  if (!reply.hostAbove) return { action: "none" };
  if (reply.below) return { action: "order", target: reply.below };
  if (reply.desktop) return { action: "order", target: reply.desktop };
  return { action: "relist" };
}

// One ordering pass for one docked program: list, order, and on a missing target or a thrown
// moveAbove list once more. A second failure answers "undock" (MD6); a host on another Space
// answers "host_away" (MD14).
export async function orderOnce({ request, moveAbove, progN, hostN }) {
  for (let attempt = 0; attempt < 2; attempt++) {
    let reply;
    try { reply = await request("order", [progN, hostN]); } catch { return "dead"; }
    const plan = orderTarget(reply);
    if (plan.action === "none" || plan.action === "host_away") return plan.action === "none" ? "ok" : "host_away";
    if (plan.action === "order") {
      try { moveAbove(`window:${plan.target}:0`); return "ok"; } catch { /* listed again below */ }
    }
  }
  return "undock";
}

export function createSettleWatch({ step, timers = globalThis, now = () => Date.now(), watchMs = WATCH_MS, everyMs = EVERY_MS }) {
  let deadline = 0;
  let timer = null;
  let running = false;

  async function tick() {
    timer = null;
    running = true;
    try { await step(); } catch { /* a failed pass is retried by the next tick */ }
    running = false;
    if (deadline && now() + everyMs < deadline) timer = timers.setTimeout(tick, everyMs);
    else deadline = 0;
  }

  function trigger() {
    const open = deadline !== 0;
    deadline = now() + watchMs;
    if (!open && !running) tick();
  }

  function stop() {
    deadline = 0;
    if (timer) timers.clearTimeout(timer);
    timer = null;
  }

  return { trigger, stop, isOpen: () => deadline !== 0 };
}
