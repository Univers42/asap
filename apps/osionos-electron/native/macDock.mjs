// The macOS docking backend (devil ruling S10): the same open / place / close the Linux panes
// answer, over the JXA helper. A docked program stays its own window; ASAP only moves it, hides it
// and keeps its own window directly below it. Everything the helper touches is a pid this file
// recorded at launch (MD9, QC5); nothing here reads the frontmost app (MD26).

import { AFTER_LAUNCH, matchWindow } from "./macDockMatch.mjs";
import { orderOnce, createSettleWatch } from "./macSettleWatch.mjs";
import { ALIGN_PT, createAlignWatch, isAligned } from "./macDockAlign.mjs";
import { afterDeath } from "./macDockClient.mjs";

// Caveat: a follow request is re-sent only when the host has been still this long; the helper ends
// its own follow 100 ms after the last change (MD19), so a pause of 60–100 ms costs one extra request.
const FOLLOW_RESEND_MS = 60;
const AX_INVALID_ELEMENT = -25202;

/**
 * deps:
 *   client     createMacDockClient(...) — request, close, revive
 *   records    createLaunchRecords(...)
 *   launch(id) → {ok}; bundlePath(id) → path | null
 *   host       { number(), bounds() → {x,y,width,height}, moveAbove(id) }
 *   refusal()  → Promise<reason | null> (MD14, read on every open)
 *   onState(tabId, state, extra?), log(line), wait(ms), timers, now(); extra is {fixedSize: true}
 *              when a shown program refused the slot size (MD11), absent otherwise
 *   onOff()    called once, when a death past the revival cap turns docking off (MD25)
 *   extrapolate  true turns on the helper's follow lead (LB16, default off)
 */
export function createMacDock(deps) {
  const { client, records, host, onState, log, timers = globalThis, now = () => Date.now() } = deps;
  const tabs = new Map();
  // MDR3: a match in progress, by tab; close, releaseAll and a helper death cancel it.
  const pending = new Map();
  // MDR3 after a helper death: every program the dock had hidden, by pid, until a helper shows it
  // again. A tab leaves `tabs` at the death, so without this a second death during recovery, or the
  // revival cap turning docking off, left it hidden for good (MDR8 run3, VS Code, 2026-12-18).
  const stranded = new Map();
  const respawns = [];
  let front = null;
  let off = false;
  let lastFollow = -Infinity;
  let hostAway = null;
  const request = (command, args) => client.request(command, args);
  const quiet = (promise) => promise.catch(() => null);

  const settle = createSettleWatch({ step: settleStep, timers, now });
  const align = createAlignWatch({ timers, check: checkAligned, onResult: onAlign });

  const shown = () => [...tabs.entries()].filter(([, tab]) => tab.shown);

  function expectedFrame(tab) {
    const b = host.bounds();
    return { x: b.x + tab.dx, y: b.y + tab.dy };
  }

  async function settleStep() {
    for (const [tabId, tab] of shown()) {
      const result = await orderOnce({ request, moveAbove: host.moveAbove, progN: tab.n, hostN: host.number() });
      if (result === "host_away") await undock(tabId, "another_space");
      else if (result === "undock") await undock(tabId, "order_failed");
    }
    await rehide();
  }

  // MD13: a program told to hide that shows itself again is hidden again.
  // Caveat: checked only during a settle watch and when the host loses focus, not on a timer, so a
  // program that unhides itself while ASAP is idle in front stays visible until the next trigger.
  async function rehide() {
    for (const tab of tabs.values()) {
      if (tab.shown) continue;
      const state = await quiet(request("hidden", [tab.pid]));
      if (state && state.hidden === false) await quiet(request("hide", [tab.pid]));
    }
  }

  async function checkAligned() {
    const tab = tabs.get(front);
    if (!tab || !tab.shown) return true;
    const reply = await request("frame", [tab.pid]);
    if (reply && !reply.frame && reply.code === AX_INVALID_ELEMENT) { await undock(front, "window_gone"); return true; }
    return isAligned(reply && reply.frame, expectedFrame(tab));
  }

  async function onAlign(result) {
    const tab = tabs.get(front);
    if (!tab || result === "aligned") return;
    if (result === "undock") { await undock(front, "not_aligned"); return; }
    await quiet(request("hide", [tab.pid]));
    tab.shown = false;
    tab.redock = true;
  }

  async function setFrame(tab, rect) {
    await request("set", [tab.pid, rect.x, rect.y, rect.width, rect.height]);
  }

  // Back to the frame it had when it was docked, visible, and no longer the helper's business.
  async function undock(tabId, why) {
    const tab = tabs.get(tabId);
    if (!tab) return;
    tabs.delete(tabId);
    if (front === tabId) { front = null; align.stop(); await quiet(request("unfollow", [])); }
    await quiet(request("unhide", [tab.pid]));
    await quiet(setFrame(tab, tab.saved));
    await quiet(request("drop", [tab.pid]));
    deps.records.forget(tab.appId);
    if (why !== "closed") log(`[programs] ${tab.appId} undocked: ${why}`);
    onState(tabId, "released");
    if (!tabs.size) { settle.stop(); client.close(); }
  }

  async function launchOutside(appId, reason) {
    await deps.launch(appId);
    return { ok: false, reason };
  }

  async function dock(tabId, appId) {
    const refusal = await deps.refusal();
    if (refusal) return launchOutside(appId, refusal);
    const bundle = await deps.bundlePath(appId);
    if (!bundle) return launchOutside(appId, "opened_outside");
    const job = { cancelled: false };
    pending.set(tabId, job);
    try { return await dockLaunched(tabId, appId, bundle, job); } finally { pending.delete(tabId); }
  }

  // MDR5: every refusal logs the raw AX code; -25211 while main is trusted says so and stays final.
  async function refused(appId, matched) {
    const why = matched ? matched.why : "helper";
    if (why === "not_trusted" && (await quiet(request("trust", [])))?.trusted) {
      log(`[programs] ${appId} not docked: no_ax (-25211 while trusted)`);
      return { ok: false, reason: "opened_outside" };
    }
    log(`[programs] ${appId} not docked: ${why}${matched && matched.code !== undefined ? ` (${matched.code})` : ""}`);
    return { ok: false, reason: why === "not_trusted" ? "not_trusted" : "opened_outside" };
  }

  async function dockLaunched(tabId, appId, bundle, job) {
    const openedAt = now();
    const started = await records.launch(appId, bundle, () => deps.launch(appId));
    if (!started.ok) return { ok: false, reason: "launch_failed" };
    if (!started.record) { log(`[programs] ${appId} not docked: ${started.handoff}`); return { ok: false, reason: "opened_outside" }; }
    const { pid } = started.record;
    // MDR1: the launch deadline counts from the `open -a` call, not from the record.
    const then = { ...AFTER_LAUNCH, untilMs: AFTER_LAUNCH.untilMs - (now() - openedAt) };
    const cancelled = () => job.cancelled;
    const matched = !cancelled() && await quiet(request("allow", [pid])) && await matchWindow({ request, pid, wait: deps.wait, then, cancelled });
    if (!matched || !matched.ok || cancelled()) {
      await quiet(request("drop", [pid]));
      records.forget(appId);
      // MDR3: a cancelled match leaves the program where it opened, never hidden.
      return cancelled() ? { ok: false, reason: "closed" } : refused(appId, matched);
    }
    const f = matched.frame;
    tabs.set(tabId, { appId, pid, n: matched.n, index: matched.index, saved: { x: f.x, y: f.y, width: f.w, height: f.h }, shown: false, dx: 0, dy: 0, size: null });
    // Hidden until the page places it, so it never shows over ASAP at a frame the page did not ask for.
    await quiet(request("hide", [pid]));
    onState(tabId, "held");
    return { ok: true };
  }

  // MDR4: the bound window was destroyed (a picker or a splash that closed). AX says so with
  // -25202; a busy program answers other codes and is not taken for gone.
  async function windowGone(tab) {
    const reply = await quiet(request("frame", [tab.pid]));
    return Boolean(reply) && !reply.frame && reply.code === AX_INVALID_ELEMENT;
  }

  // MD11: a program that refuses the slot size (Calculator) is centred in the slot; on an axis where
  // it is larger than the slot it keeps the slot's top-left. Answers the inset from the slot's
  // top-left, or null when the program took the size.
  // Caveat: the size is read once, right after the set. A program that applies a size after the
  // AX call returns reads as fixed and stays centred at its old size until the next place; a host
  // resize during a follow keeps the old centring until the page places the slot again.
  async function centre(tab, rect) {
    const reply = await quiet(request("frame", [tab.pid]));
    const f = reply && reply.frame;
    if (!f || !(f.w >= 1 && f.h >= 1)) return null;
    if (Math.abs(f.w - rect.width) <= ALIGN_PT && Math.abs(f.h - rect.height) <= ALIGN_PT) return null;
    // Whole points: AX reports whole-point positions, so the read-back equals the expected frame.
    const inset = { x: Math.max(0, Math.floor((rect.width - f.w) / 2)), y: Math.max(0, Math.floor((rect.height - f.h) / 2)) };
    if (inset.x || inset.y) await setFrame(tab, { x: rect.x + inset.x, y: rect.y + inset.y, width: f.w, height: f.h });
    return inset;
  }

  async function show(tabId, tab, rect) {
    if (await windowGone(tab)) { await undock(tabId, "window_gone"); return; }
    await setFrame(tab, rect);
    const inset = await centre(tab, rect);
    tab.inset = inset || { x: 0, y: 0 };
    const b = host.bounds();
    tab.dx = rect.x + tab.inset.x - b.x;
    tab.dy = rect.y + tab.inset.y - b.y;
    tab.size = { width: rect.width, height: rect.height };
    tab.dw = rect.width - b.width;
    tab.dh = rect.height - b.height;
    if (!tab.shown) await request("unhide", [tab.pid]);
    tab.shown = true;
    tab.redock = false;
    front = tabId;
    settle.trigger();
    if (inset) onState(tabId, "held", { fixedSize: true });
    else onState(tabId, "held");
  }

  async function hide(tabId, tab) {
    if (front === tabId) { front = null; align.stop(); await quiet(request("unfollow", [])); }
    if (tab.shown) await request("hide", [tab.pid]);
    tab.shown = false;
    onState(tabId, "hidden");
  }

  // MD25: the helper is gone and with it every bound window. Programs go back to their dock-time
  // frames when the helper may come back; with the helper off they keep their last frame.
  async function helperDied(reason) {
    for (const job of pending.values()) job.cancelled = true;
    settle.stop();
    align.stop();
    const lost = [...tabs.entries()];
    tabs.clear();
    front = null;
    for (const [, tab] of lost) stranded.set(tab.pid, tab);
    log(`[programs] helper ended (${reason}); ${lost.length} program(s) undocked`);
    for (const [tabId] of lost) onState(tabId, "released");
    const decision = afterDeath(now(), respawns);
    if (decision === "off") {
      if (!off) { off = true; deps.onOff?.(); }
      // One last helper, only to show what the dock hid: unhide is no AX call, so the program
      // that kept the helper from answering cannot stop it.
      if (stranded.size) {
        client.revive();
        for (const tab of [...stranded.values()]) await recover(tab, { showOnly: true });
        client.close();
      }
      for (const tab of stranded.values()) records.forget(tab.appId);
      stranded.clear();
      return;
    }
    respawns.push(now());
    client.revive();
    for (const tab of [...stranded.values()]) await recover(tab);
    if (!tabs.size) client.close();
  }

  // Recovery only, never a re-dock: allow the recorded pid again if it is still the same process,
  // rebind, show it at its dock-time frame (not when only showing it), drop it. It stays stranded
  // until the unhide is answered, so a death mid-recovery hands it to the next one.
  async function recover(tab, { showOnly = false } = {}) {
    const live = await quiet(records.live(tab.appId));
    if (!live || live.pid !== tab.pid) {
      records.forget(tab.appId);
      stranded.delete(tab.pid);
      return;
    }
    await quiet(request("allow", [tab.pid]));
    if (!showOnly && await quiet(request("bind", [tab.pid, tab.index]))) await quiet(setFrame(tab, tab.saved));
    if (await quiet(request("unhide", [tab.pid]))) {
      records.forget(tab.appId);
      stranded.delete(tab.pid);
    }
    await quiet(request("drop", [tab.pid]));
  }

  const api = {
    isOff: () => off,
    async open(tabId, appId) {
      if (off) return { ok: false, reason: "helper_off" };
      if (tabs.has(tabId) || pending.has(tabId)) return { ok: false, reason: "busy" };
      return dock(tabId, appId);
    },
    async place(tabId, rect) {
      const tab = tabs.get(tabId);
      if (!tab) return;
      try {
        if (rect) await show(tabId, tab, rect);
        else await hide(tabId, tab);
      } catch (e) {
        log(`[programs] place: ${e.message}`);
      }
    },
    async close(tabId) {
      const job = pending.get(tabId);
      if (job) job.cancelled = true;
      await undock(tabId, "closed");
      return { released: true };
    },
    async releaseAll() {
      for (const job of pending.values()) job.cancelled = true;
      for (const tabId of [...tabs.keys()]) await undock(tabId, "closed");
    },
    holding: () => tabs.size > 0,
    // MD15, MD18: anything ASAP draws over the program area hides the shown programs first.
    async cover() {
      const covered = shown();
      for (const [, tab] of covered) { await quiet(request("hide", [tab.pid])); tab.shown = false; }
      return async () => {
        for (const [tabId, tab] of covered) {
          if (tabs.get(tabId) !== tab) continue;
          await quiet(request("unhide", [tab.pid]));
          tab.shown = true;
        }
        if (covered.length) settle.trigger();
      };
    },
    hostActive() {
      if (tabs.size) settle.trigger();
      const tab = tabs.get(front);
      if (!tab || !tab.redock) return;
      const at = expectedFrame(tab);
      void api.place(front, { x: at.x - tab.inset.x, y: at.y - tab.inset.y, ...tab.size });
    },
    hostInactive: () => (tabs.size ? quiet(rehide()) : Promise.resolve()),
    hostMoved() {
      const tab = tabs.get(front);
      if (!tab || !tab.shown) return;
      if (now() - lastFollow > FOLLOW_RESEND_MS) void quiet(request("follow", [host.number(), tab.pid, tab.dx, tab.dy, tab.dw, tab.dh, deps.extrapolate === true ? 1 : 0]));
      lastFollow = now();
      align.moved();
    },
    // MD14: host minimised or hidden → programs hidden; shown again with the host.
    async hostAway() {
      if (hostAway) return;
      hostAway = shown();
      for (const [, tab] of hostAway) { await quiet(request("hide", [tab.pid])); tab.shown = false; }
    },
    async hostBack() {
      const back = hostAway || [];
      hostAway = null;
      for (const [tabId, tab] of back) {
        if (tabs.get(tabId) !== tab) continue;
        await quiet(request("unhide", [tab.pid]));
        tab.shown = true;
      }
      if (back.length) settle.trigger();
    },
    helperDied,
  };
  return api;
}
