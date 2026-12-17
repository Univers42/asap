// A program from this computer, shown inside its pane (Linux X11, ruling PH1–PH12): main launches it
// by id, takes the one new window the window manager lists, and reparents it into a borderless
// container that main's own X connection owns: a top-level kept above ASAP (WM_TRANSIENT_FOR) and
// moved over the pane. The container is never inside ASAP's own window: a crash of ASAP destroys
// that window and everything in it, while the save-set gives a container's program back to the
// desktop (measured 2026-12-17: kate kept its unsaved text after kill -9 of ASAP).
//
// Caveat: the window is told apart by appearing in _NET_CLIENT_LIST after the launch, as a normal
// window not owned by ASAP, with the entry's class when one is known. A program that opens two
// normal windows at once, or one whose class matches neither name while another window appears in
// the same span, is left outside ("opened_outside") rather than guessed.
// Caveat: the container follows ASAP's window from its ConfigureNotify; during a drag it trails by
// the time main takes to answer one event (5 ms measured for a single move, kwin).

import { EVENT_MASK } from "./x11Wire.mjs";

const FIND_MS = 15000;
// Caveat: a program that takes longer than this to close (a slow save on exit) comes back to the
// desktop for the rest of it; it is never killed, only shown again.
const CLOSE_GRACE_MS = 1500;
const NOTIFY_INFERIOR = 2;
const WM_TRANSIENT_FOR = 68;
const WM_NORMAL_HINTS = 40;
const WM_SIZE_HINTS = 41;
const clampExtent = (n) => (Number.isInteger(n) ? Math.min(Math.max(n, 0), 64) : 0);
const ATOM_NAMES = ["_NET_CLIENT_LIST", "_NET_WM_PID", "_NET_WM_WINDOW_TYPE", "_NET_WM_WINDOW_TYPE_NORMAL", "_GTK_FRAME_EXTENTS", "WM_PROTOCOLS", "WM_DELETE_WINDOW", "_MOTIF_WM_HINTS", "_NET_WM_STATE", "_NET_WM_STATE_SKIP_TASKBAR", "_NET_WM_STATE_SKIP_PAGER", "_NET_ACTIVE_WINDOW"];

export function createProgramPanes({ x11, host, ownPid, launch, windowClass, onState, scale = () => 1, timers = globalThis, findMs = FIND_MS, closeGraceMs = CLOSE_GRACE_MS }) {
  const tabs = new Map();
  const finding = new Map();
  let atoms = null;

  async function setUp() {
    if (atoms) return;
    const ids = await Promise.all(ATOM_NAMES.map((n) => x11.internAtom(n)));
    atoms = Object.fromEntries(ATOM_NAMES.map((n, i) => [n, ids[i]]));
    await x11.changeWindowAttributes(x11.root, { eventMask: EVENT_MASK.property });
    await x11.changeWindowAttributes(host, { eventMask: EVENT_MASK.structure });
  }
  const clients = async () => {
    const list = await x11.getProperty(x11.root, atoms._NET_CLIENT_LIST, 33);
    return list.format === 32 ? list.values : [];
  };
  const quietly = (p) => p.catch(() => undefined);

  async function isCandidate(w, cls) {
    const [pid, type, wmClass] = await Promise.all([
      x11.getProperty(w, atoms._NET_WM_PID, 6),
      x11.getProperty(w, atoms._NET_WM_WINDOW_TYPE, 4),
      x11.getProperty(w, 67 /* WM_CLASS */, 31),
    ]).catch(() => [null, null, null]);
    if (!pid || pid.values[0] === ownPid) return false;
    if (type.values.length && !type.values.includes(atoms._NET_WM_WINDOW_TYPE_NORMAL)) return false;
    if (!cls) return true;
    return Buffer.from(wmClass.values).toString("latin1").toLowerCase().split("\0").includes(cls.toLowerCase());
  }

  // Resolves the one new window, or null when none or several came within the deadline.
  function findNew(before, cls, job) {
    return new Promise((resolve) => {
      let busy = false;
      let again = false;
      const finish = (w) => { off(); timers.clearTimeout(timer); job.done = true; resolve(w); };
      // A change that lands while a check runs is checked again right after it, never dropped.
      const check = async () => {
        if (job.done) return;
        if (busy) return void (again = true);
        busy = true;
        const fresh = (await clients().catch(() => [])).filter((w) => !before.has(w));
        const ok = [];
        for (const w of fresh) if (await isCandidate(w, cls)) ok.push(w);
        busy = false;
        if (job.done) return;
        if (job.aborted) finish(null);
        else if (ok.length === 1) finish(ok[0]);
        else if (ok.length > 1) finish(null);
        else if (again) { again = false; void check(); }
      };
      const off = x11.onEvent((e) => { if (e.type === "property" && e.window === x11.root && e.atom === atoms._NET_CLIENT_LIST) void check(); });
      const timer = timers.setTimeout(() => finish(null), findMs);
      void check();
    });
  }

  async function hold(tabId, window) {
    const ext = (await x11.getProperty(window, atoms._GTK_FRAME_EXTENTS, 6).catch(() => ({ values: [] }))).values;
    const extents = { left: clampExtent(ext[0]), right: clampExtent(ext[1]), top: clampExtent(ext[2]), bottom: clampExtent(ext[3]) };
    const box = await x11.createWindow({ parent: x11.root, x: 0, y: 0, width: 1, height: 1, eventMask: EVENT_MASK.focus });
    await x11.changeProperty(box, WM_TRANSIENT_FOR, 33, [host]);
    await x11.changeProperty(box, atoms._MOTIF_WM_HINTS, atoms._MOTIF_WM_HINTS, [2, 0, 0, 0, 0]);
    await x11.changeProperty(box, atoms._NET_WM_STATE, 4, [atoms._NET_WM_STATE_SKIP_TASKBAR, atoms._NET_WM_STATE_SKIP_PAGER]);
    await x11.changeSaveSet(window, true);
    await x11.reparentWindow(window, box, -extents.left, -extents.top);
    await x11.mapWindow(window);
    await x11.changeWindowAttributes(window, { eventMask: EVENT_MASK.structure });
    tabs.set(tabId, { window, box, extents, shown: false, local: null });
    onState(tabId, "held");
  }

  async function open(tabId, appId) {
    if (tabs.has(tabId) || finding.has(tabId)) return { ok: false, reason: "busy" };
    await setUp();
    // The job exists before the launch, so a close that comes while the program starts is seen.
    const job = { done: false, aborted: false };
    finding.set(tabId, job);
    try {
      const before = new Set(await clients());
      const cls = await windowClass(appId).catch(() => null);
      const started = await launch(appId);
      if (!started?.ok) return { ok: false, reason: started?.reason ?? "launch_failed" };
      const window = job.aborted ? null : await findNew(before, cls, job);
      if (!window || job.aborted) return { ok: false, reason: job.aborted ? "closed" : "opened_outside" };
      await hold(tabId, window);
      return { ok: true };
    } finally {
      finding.delete(tabId);
    }
  }

  // Puts the container over the pane, in the root's pixels; `local` is the pane in ASAP's window.
  async function moveOver(tab) {
    const { x, y, width, height } = tab.local;
    const at = await x11.translateCoordinates(host, x11.root, x, y);
    const e = tab.extents;
    if (!tab.shown) await x11.changeProperty(tab.box, WM_NORMAL_HINTS, WM_SIZE_HINTS, [3, at.x, at.y, width, height, ...new Array(13).fill(0)]);
    await x11.configureWindow(tab.box, { x: at.x, y: at.y, width, height });
    await x11.configureWindow(tab.window, { x: -e.left, y: -e.top, width: width + e.left + e.right, height: height + e.top + e.bottom });
    if (!tab.shown) await x11.mapWindow(tab.box);
    tab.shown = true;
  }

  async function place(tabId, bounds) {
    const tab = tabs.get(tabId);
    if (!tab) return;
    if (!bounds) {
      tab.local = null;
      if (tab.shown) {
        tab.shown = false;
        await quietly(x11.unmapWindow(tab.box));
      }
      return;
    }
    const s = scale();
    tab.local = { x: Math.round(bounds.x * s), y: Math.round(bounds.y * s), width: Math.max(1, Math.round(bounds.width * s)), height: Math.max(1, Math.round(bounds.height * s)) };
    await quietly(moveOver(tab));
  }

  async function release(tabId, state = "released") {
    const tab = tabs.get(tabId);
    if (!tab) return;
    tabs.delete(tabId);
    const at = await x11.translateCoordinates(tab.box, x11.root).catch(() => ({ x: 0, y: 0 }));
    await quietly(x11.changeWindowAttributes(tab.window, { eventMask: 0 }));
    await quietly(x11.reparentWindow(tab.window, x11.root, at.x, at.y));
    await quietly(x11.changeSaveSet(tab.window, false));
    await quietly(x11.destroyWindow(tab.box));
    onState(tabId, state);
  }

  // PH8: the tab has gone. The program is hidden and asked to close; one still running after the
  // grace (it asked to save, or ignored the ask) goes back to the desktop. Never killed, never
  // left hidden without a tab.
  async function close(tabId) {
    const job = finding.get(tabId);
    if (job) {
      job.aborted = true;
      return { released: true };
    }
    const tab = tabs.get(tabId);
    if (!tab) return { released: true };
    const protocols = await x11.getProperty(tab.window, atoms.WM_PROTOCOLS, 4).catch(() => ({ values: [] }));
    if (!protocols.values.includes(atoms.WM_DELETE_WINDOW)) {
      await release(tabId);
      return { released: true };
    }
    tab.shown = false;
    tab.local = null;
    await quietly(x11.unmapWindow(tab.box));
    const event = Buffer.alloc(32);
    event[0] = 33;
    event[1] = 32;
    event.writeUInt32LE(tab.window, 4);
    event.writeUInt32LE(atoms.WM_PROTOCOLS, 8);
    event.writeUInt32LE(atoms.WM_DELETE_WINDOW, 12);
    await quietly(x11.sendEvent(tab.window, 0, event));
    timers.setTimeout(() => { if (tabs.get(tabId) === tab) void release(tabId); }, closeGraceMs);
    return { closing: true };
  }

  const releaseAll = () => Promise.all([...tabs.keys()].map((id) => release(id)));

  // PH5: the keyboard reaches a program through the window manager. A focused slot asks it to
  // activate the container as a pager would (EWMH source 2), which focus-stealing rules allow.
  async function focus(tabId) {
    const tab = tabs.get(tabId);
    if (!tab?.shown) return false;
    const event = Buffer.alloc(32);
    event[0] = 33;
    event[1] = 32;
    event.writeUInt32LE(tab.box, 4);
    event.writeUInt32LE(atoms._NET_ACTIVE_WINDOW, 8);
    event.writeUInt32LE(2, 12);
    event.writeUInt32LE(host, 20);
    await x11.sendEvent(x11.root, EVENT_MASK.substructureNotify | EVENT_MASK.substructureRedirect, event);
    return true;
  }

  // A program that exits unmaps its window and then destroys it. The destroy is already queued
  // before a sync's answer, so a tab still held after one round trip was only hidden (to a tray):
  // that one goes back to the desktop.
  async function releaseUnlessDestroyed(id, tab) {
    await quietly(x11.sync());
    if (tabs.get(id) === tab) await release(id);
  }

  x11.onEvent((e) => {
    if (e.type === "closed") {
      for (const job of finding.values()) job.aborted = true;
      for (const id of [...tabs.keys()]) { tabs.delete(id); onState(id, "released"); }
      return;
    }
    if (e.window === host && e.event === host) {
      if (e.type === "configure") for (const tab of tabs.values()) if (tab.shown && tab.local) void quietly(moveOver(tab));
      if (e.type === "destroy") void releaseAll();
      return;
    }
    if (e.type === "focusIn" && e.detail !== NOTIFY_INFERIOR) {
      for (const tab of tabs.values()) if (tab.box === e.window) void quietly(x11.setInputFocus(tab.window));
      return;
    }
    if (e.type !== "destroy" && e.type !== "unmap") return;
    for (const [id, tab] of tabs) {
      if (tab.window !== e.window || e.event !== tab.window) continue;
      if (e.type === "destroy") {
        tabs.delete(id);
        void quietly(x11.destroyWindow(tab.box));
        onState(id, "closed");
      } else void releaseUnlessDestroyed(id, tab);
    }
  });

  return { open, place, close, focus, releaseAll, held: () => [...tabs.keys()] };
}
