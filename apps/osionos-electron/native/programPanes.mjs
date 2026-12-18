// A program from this computer, shown inside its pane (Linux X11; groot ruling PH1–PH12 and devil
// ruling S9 PP1–PP16): main launches it by id, takes the one new window of the entry's class
// (programFind.mjs), holds it in a container main's own connection owns (programHold.mjs), and
// keeps that container over the pane. The window manager decides who has the keyboard: main only
// passes the focus it gives a container on to the program, and gives it to ASAP before a focused
// pane hides (PP7c). One place moves the keyboard (giveKeyboard, PP7g).
//
// Caveat: the container follows ASAP's window from its ConfigureNotify; during a drag it trails by
// the time main takes to answer one event.
// Caveat: a placement is read back for up to PLACE_CHECK_MS; a window manager slower than that to
// apply a move gets the pane hidden ("hidden") until the next move places it.

import { EVENT_MASK, clientMessage } from "./x11Wire.mjs";
import { internAtoms } from "./programWindow.mjs";
import { askToClose, isCloseTarget, ownerDeps } from "./programOwner.mjs";
import { createProgramFinder } from "./programFind.mjs";
import { holdWindow, releaseWindow } from "./programHold.mjs";

export { readWindowManager } from "./programWindow.mjs";

const FIND_MS = 15000;
// Caveat: a program that takes longer than this to close (a slow save on exit) comes back to the
// desktop for the rest of it; it is never killed, only shown again.
const CLOSE_GRACE_MS = 1500;
// Caveat: a window unmapped and destroyed further apart than this (CLion's splash: 5 ms on kwin,
// 2026-12-18) is taken for one hidden to a tray, so its tab closes instead of following.
const WITHDRAW_GRACE_MS = 500;
const PLACE_CHECK_MS = 100;
// Caveat: a program that resizes itself more than this many times in a second is taken for one
// fighting the pane and hidden; a program animating its own size legitimately is hidden too.
const FIGHT_LIMIT = 3;
const NOTIFY_INFERIOR = 2;
const WM_NORMAL_HINTS = 40;
const WM_SIZE_HINTS = 41;
const OWN_SIZES_KEPT = 8;
const quietly = (p) => p.catch(() => undefined);

export function createProgramPanes({ x11, host, ownPid, launch, windowMatch, onState, scale = () => 1, timers = globalThis, findMs = FIND_MS, closeGraceMs = CLOSE_GRACE_MS, placeCheckMs = PLACE_CHECK_MS, owner = ownerDeps() }) {
  const tabs = new Map();
  let atoms = null;
  let watching = false;
  let hostShown = true;
  let covers = 0;
  const wait = (ms) => new Promise((resolve) => timers.setTimeout(resolve, ms));

  // PP14: the root and ASAP's window are watched only while a tab holds or finds a program.
  async function watch(on) {
    if (on === watching) return;
    watching = on;
    await quietly(x11.changeWindowAttributes(x11.root, { eventMask: on ? EVENT_MASK.property : 0 }));
    await quietly(x11.changeWindowAttributes(host, { eventMask: on ? EVENT_MASK.structure : 0 }));
  }
  const isHeld = (w) => [...tabs.values()].some((t) => t.window === w);
  const finder = createProgramFinder({ x11, ownPid, launch, windowMatch, isHeld, timers, findMs, owner });
  const settleWatch = () => watch(tabs.size > 0 || finder.count() > 0);

  // PP7g: the one place main moves the keyboard. `activate` also asks the window manager to make
  // the target the active window, the way a pager does.
  async function giveKeyboard(target, activate = false) {
    if (activate) await quietly(x11.sendEvent(x11.root, EVENT_MASK.substructureNotify | EVENT_MASK.substructureRedirect, clientMessage(target, atoms._NET_ACTIVE_WINDOW, 2)));
    await quietly(x11.setInputFocus(target));
  }

  async function keyboardIn(tab) {
    let w = (await x11.getInputFocus()).focus;
    for (let depth = 0; w > 1 && depth < 16; depth += 1) {
      if (w === tab.box || w === tab.window) return true;
      w = (await x11.queryTree(w)).parent;
    }
    return false;
  }

  // PP7c: a pane that has the keyboard hands it to ASAP before it disappears, so the keys never
  // fall to the root and from there to whatever window is under the pointer.
  async function hideBox(tab) {
    if (!tab.shown) return;
    tab.shown = false;
    if (await keyboardIn(tab).catch(() => false)) await giveKeyboard(host, true);
    await quietly(x11.unmapWindow(tab.box));
  }

  function setHidden(tabId, tab, hidden) {
    if (tab.hidden === hidden) return;
    tab.hidden = hidden;
    onState(tabId, hidden ? "hidden" : "held");
  }

  async function openNow(tabId, appId, job) {
    atoms ??= await internAtoms(x11);
    await watch(true);
    const got = await finder.launched(atoms, appId, job);
    if (!got.window) return { ok: false, reason: got.reason };
    return (await hold(tabId, got.window, got.found)) ? { ok: true } : { ok: false, reason: "hold_failed" };
  }

  // `found` (the window match, the client list before the launch, the launch record) is what a
  // search for the next window needs; `local` puts a window that takes over a placed tab where the
  // last one was.
  async function hold(tabId, window, found, local = null) {
    const held = await holdWindow(x11, atoms, { window, host, ownPid }).catch(() => null);
    if (!held) return false;
    const tab = { window, ...held, ...found, shown: false, hidden: false, local, seq: 0, want: null, ownSizes: [], fights: [] };
    tabs.set(tabId, tab);
    onState(tabId, "held");
    if (local) await quietly(moveOver(tabId, tab));
    return true;
  }

  // LP4: a first window that goes while its recorded process runs (CLion's splash): the tab waits up
  // to findMs for that process's next window of the class, and closes when none comes or it ends.
  async function followNext(tabId, tab) {
    const held = await finder.search(tabId, async (job) => {
      if (!(await owner.runs(tab.record))) return false;
      const window = await finder.nextWindow(atoms, tab, job);
      return Boolean(window) && hold(tabId, window, { match: tab.match, before: tab.before, record: tab.record }, tab.local);
    }, tab);
    if (!held) onState(tabId, "closed");
    await settleWatch();
  }

  // PP4: one search at a time across all tabs (programFind.mjs).
  async function open(tabId, appId) {
    if (tabs.has(tabId) || finder.has(tabId)) return { ok: false, reason: "busy" };
    try {
      return await finder.search(tabId, (job) => openNow(tabId, appId, job));
    } finally {
      await settleWatch();
    }
  }

  // PP13: each placement is read back; one the window manager put elsewhere hides the pane.
  async function confirmPlacement(tabId, tab, seq, want) {
    const current = () => tab.seq === seq && tabs.get(tabId) === tab;
    for (let waited = 0; current(); waited += 10) {
      const [at, size] = await Promise.all([x11.translateCoordinates(tab.box, x11.root), x11.getGeometry(tab.box)]);
      if (at.x === want.x && at.y === want.y && size.width === want.width && size.height === want.height) return setHidden(tabId, tab, false);
      if (waited >= placeCheckMs) break;
      await wait(10);
    }
    if (!current()) return;
    await hideBox(tab);
    setHidden(tabId, tab, true);
  }

  // Puts the container over the pane, in the root's pixels; `local` is the pane in ASAP's window.
  async function moveOver(tabId, tab) {
    if (!hostShown) return setHidden(tabId, tab, true);
    if (covers > 0) return;
    const seq = ++tab.seq;
    const { x, y, width, height } = tab.local;
    const at = await x11.translateCoordinates(host, x11.root, x, y);
    const e = tab.extents;
    const want = { x: at.x, y: at.y, width, height };
    tab.want = { x: -e.left, y: -e.top, width: width + e.left + e.right, height: height + e.top + e.bottom };
    tab.ownSizes = [...tab.ownSizes.slice(1 - OWN_SIZES_KEPT), tab.want];
    if (!tab.shown) await x11.changeProperty(tab.box, WM_NORMAL_HINTS, WM_SIZE_HINTS, [3, at.x, at.y, width, height, ...new Array(13).fill(0)]);
    await x11.configureWindow(tab.box, want);
    await x11.configureWindow(tab.window, tab.want);
    if (!tab.shown) await x11.mapWindow(tab.box);
    tab.shown = true;
    await confirmPlacement(tabId, tab, seq, want);
  }

  // A tab between two windows of its program only records where its pane is, for the next one.
  async function place(tabId, bounds) {
    const tab = tabs.get(tabId) ?? finder.follows(tabId);
    if (!tab) return;
    const s = scale();
    tab.local = bounds && { x: Math.round(bounds.x * s), y: Math.round(bounds.y * s), width: Math.max(1, Math.round(bounds.width * s)), height: Math.max(1, Math.round(bounds.height * s)) };
    if (tabs.get(tabId) !== tab) return;
    if (tab.local) return quietly(moveOver(tabId, tab));
    tab.seq += 1;
    await hideBox(tab);
  }

  async function release(tabId, state = "released") {
    const tab = tabs.get(tabId);
    if (!tab) return;
    tabs.delete(tabId);
    if (tab.shown && (await keyboardIn(tab).catch(() => false))) await giveKeyboard(host, true);
    await releaseWindow(x11, tab);
    onState(tabId, state);
    await settleWatch();
  }

  // PH8/PP10/LP5: the tab has gone. The launched process's own window is hidden and asked to close
  // (any other window is released, never asked); one still running after the grace (it asked to
  // save, or ignored the ask) goes back to the desktop. Never killed, never left hidden without a tab.
  // A terminal is released, never asked: asked, konsole closed with no prompt and its vim lost an
  // unsaved edit (kwin and xfwm4, 5/5; the realwm lp9 case), so what runs in it keeps running.
  async function close(tabId) {
    if (finder.stop(tabId)) return { released: true };
    const tab = tabs.get(tabId);
    if (!tab) return { released: true };
    if (tab.match?.terminal || !(await isCloseTarget(x11, atoms, tab.window, tab.record, owner).catch(() => false))) {
      await release(tabId);
      return { released: true };
    }
    tab.local = null;
    tab.seq += 1;
    tab.closing = true;
    await hideBox(tab);
    // QC3 again after the await: the window id must still name the recorded process when asked.
    if (!(await isCloseTarget(x11, atoms, tab.window, tab.record, owner).catch(() => false))) {
      await release(tabId);
      return { released: true };
    }
    await quietly(askToClose(x11, atoms, tab.window));
    timers.setTimeout(() => { if (tabs.get(tabId) === tab) void release(tabId); }, closeGraceMs);
    return { closing: true };
  }

  const releaseAll = () => Promise.all([...tabs.keys()].map((id) => release(id)));

  // A program that exits, or drops a splash, unmaps its window and then destroys it; a tab still
  // held after the grace was only hidden (to a tray): that one goes back to the desktop.
  async function releaseUnlessDestroyed(id, tab) {
    await quietly(x11.sync());
    if (tabs.get(id) === tab) await new Promise((resolve) => timers.setTimeout(resolve, WITHDRAW_GRACE_MS));
    if (tabs.get(id) === tab) await release(id);
  }

  // PP6: a program that took its window out of the container has left; nothing to give back.
  async function leftByItself(id, tab) {
    tabs.delete(id);
    await quietly(x11.changeWindowAttributes(tab.window, { eventMask: 0 }));
    await quietly(x11.changeSaveSet(tab.window, false));
    await quietly(x11.destroyWindow(tab.box));
    onState(id, "released");
    await settleWatch();
  }

  // PP6: a program that resizes or moves itself inside the pane is put back; one that keeps at it
  // is hidden. Sizes main itself asked for are not the program's doing.
  async function holdToPane(id, tab, e) {
    if (!tab.want || tab.ownSizes.some((s) => s.x === e.x && s.y === e.y && s.width === e.width && s.height === e.height)) return;
    const now = Date.now();
    tab.fights = [...tab.fights.filter((at) => now - at < 1000), now];
    if (tab.fights.length > FIGHT_LIMIT) {
      await hideBox(tab);
      return setHidden(id, tab, true);
    }
    await quietly(x11.configureWindow(tab.window, tab.want));
  }

  function onProgramEvent(id, tab, e) {
    if (e.type === "destroy") {
      tabs.delete(id);
      void quietly(x11.destroyWindow(tab.box));
      if (!tab.closing && tab.record) return void followNext(id, tab);
      onState(id, "closed");
      void settleWatch();
    } else if (e.type === "unmap") void releaseUnlessDestroyed(id, tab);
    else if (e.type === "reparent" && e.parent !== tab.box) void leftByItself(id, tab);
    else if (e.type === "configure") void holdToPane(id, tab, e);
  }

  // PP3: ASAP minimized (its window unmapped) hides every pane. Unlike hideBox, ASAP is not
  // activated, which would undo the minimize: the keyboard is the window manager's to move.
  // Caveat: a window manager that keeps a minimized window mapped sends no UnmapNotify, so its
  // panes stay over the desktop; one that leaves the focus on the root after a minimize lets keys
  // reach the window under the pointer, never the held program (its container is unmapped).
  function hideWithHost() {
    hostShown = false;
    for (const [id, tab] of tabs) {
      tab.seq += 1;
      if (tab.shown) void quietly(x11.unmapWindow(tab.box));
      tab.shown = false;
      if (tab.local) setHidden(id, tab, true);
    }
  }

  // PP7d: an ASAP box is up. Every pane hides first and a focused one hands the keyboard to ASAP,
  // so the box gets the keys; a pane that is merely covered keeps its tab state ("held").
  async function cover() {
    covers += 1;
    if (covers > 1) return;
    await Promise.all([...tabs.values()].map((tab) => { tab.seq += 1; return hideBox(tab); }));
  }

  async function uncover() {
    covers = Math.max(0, covers - 1);
    if (covers > 0) return;
    await Promise.all([...tabs].filter(([, tab]) => tab.local).map(([id, tab]) => quietly(moveOver(id, tab))));
  }

  x11.onEvent((e) => {
    if (e.type === "closed") {
      finder.stopAll();
      for (const id of [...tabs.keys()]) { tabs.delete(id); onState(id, "released"); }
      return;
    }
    if (e.window === host && e.event === host) {
      if (e.type === "unmap") hideWithHost();
      if (e.type === "map") hostShown = true;
      if (e.type === "configure" || e.type === "map") for (const [id, tab] of tabs) if (tab.local && (tab.shown || tab.hidden)) void quietly(moveOver(id, tab));
      if (e.type === "destroy") void releaseAll();
      return;
    }
    if (e.type === "focusIn" && e.detail !== NOTIFY_INFERIOR) {
      for (const tab of tabs.values()) if (tab.box === e.window) void giveKeyboard(tab.window);
      return;
    }
    for (const [id, tab] of tabs) if (tab.window === e.window && e.event === tab.window) onProgramEvent(id, tab, e);
  });

  return { open, place, close, releaseAll, cover, uncover, held: () => [...tabs.keys()] };
}
