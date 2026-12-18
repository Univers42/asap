// Which window is the program's (devil ruling S9 PP4, LP2), and which window manager runs (PP12):
// the read-only half of a program pane. Nothing here changes a window.
//
// Caveat: the program's window is told apart by appearing in _NET_CLIENT_LIST after the launch,
// as a normal top-level (no WM_TRANSIENT_FOR) carrying the entry's window class, owned by the one
// process the launch recorded (programOwner.mjs). A program that opens two such windows at once,
// or one that maps its window under another class, is left outside ("opened_outside") rather than
// guessed; one that never names a class is never held. "opened_outside" needs a fresh window the
// launched process owns, or one of the entry's class from another owner; any other new window
// (another program the owner opened meanwhile) leaves "no_new_window", which does not tell a
// tray-only program from a slow one.

import { ownsWindow } from "./programOwner.mjs";

export const ATOM_NAMES = [
  "_NET_CLIENT_LIST", "_NET_WM_PID", "_NET_WM_WINDOW_TYPE", "_NET_WM_WINDOW_TYPE_NORMAL", "_NET_WM_WINDOW_TYPE_DIALOG",
  "_GTK_FRAME_EXTENTS",
  "WM_PROTOCOLS", "WM_DELETE_WINDOW", "_MOTIF_WM_HINTS", "_NET_WM_STATE", "_NET_WM_STATE_SKIP_TASKBAR",
  "_NET_WM_STATE_SKIP_PAGER", "_KDE_NET_WM_STATE_SKIP_SWITCHER", "_NET_ACTIVE_WINDOW", "_NET_WM_USER_TIME", "_NET_SUPPORTING_WM_CHECK", "_NET_WM_NAME", "UTF8_STRING",
];
export const WM_CLASS = 67;
export const WM_TRANSIENT_FOR = 68;
const XA_WINDOW = 33;
const XA_CARDINAL = 6;
const XA_ATOM = 4;
const XA_STRING = 31;

export async function internAtoms(x11) {
  const ids = await Promise.all(ATOM_NAMES.map((n) => x11.internAtom(n)));
  return Object.fromEntries(ATOM_NAMES.map((n, i) => [n, ids[i]]));
}

const text = (values) => Buffer.from(values).toString("utf8");

/** PP12: the running EWMH window manager's name, or null when none answers. A check window that
 *  does not point at itself is a leftover of a manager that died, so it counts as none. */
export async function readWindowManager(x11) {
  const atoms = await internAtoms(x11);
  const check = (w) => x11.getProperty(w, atoms._NET_SUPPORTING_WM_CHECK, XA_WINDOW).then((p) => p.values[0] ?? 0, () => 0);
  const child = await check(x11.root);
  if (!child || (await check(child)) !== child) return null;
  const name = await x11.getProperty(child, atoms._NET_WM_NAME, atoms.UTF8_STRING).catch(() => ({ values: [] }));
  return name.values.length ? text(name.values) : null;
}

/** PP4: a window shaped like the program window of an entry of class `cls`, whoever owns it. */
export async function isProgramWindow(x11, atoms, w, { cls, ownPid, isHeld }) {
  if (!cls || isHeld(w)) return false;
  const read = (prop, type) => x11.getProperty(w, prop, type).then((p) => p.values, () => null);
  const [pid, type, transient, wmClass] = await Promise.all([
    read(atoms._NET_WM_PID, XA_CARDINAL), read(atoms._NET_WM_WINDOW_TYPE, XA_ATOM), read(WM_TRANSIENT_FOR, XA_WINDOW), read(WM_CLASS, XA_STRING),
  ]);
  if (pid?.[0] === ownPid) return false;
  if (!type || (type.length && !type.includes(atoms._NET_WM_WINDOW_TYPE_NORMAL))) return false;
  if (transient === null || transient.length) return false;
  return Buffer.from(wmClass ?? []).toString("latin1").toLowerCase().split("\0").includes(cls.toLowerCase());
}

export async function clientList(x11, atoms) {
  const list = await x11.getProperty(x11.root, atoms._NET_CLIENT_LIST, XA_WINDOW);
  return list.format === 32 ? list.values : [];
}

/** Resolves the one new program window `rules.record`'s process owns, or null when none or several
 *  came before `deadlineMs` or the job was aborted. `job.sawOwn` says whether the recorded process
 *  mapped a window that is not held (another class, a transient, two at once), `job.sawOutside`
 *  whether one of the entry's shape came from another owner. A client-list
 *  change that lands while a check runs is checked again right after it, never dropped.
 *  `job.stop()` ends the search at once. */
export function findNewWindow({ x11, atoms, before, rules, job, timers, deadlineMs }) {
  return new Promise((resolve) => {
    let busy = false;
    let again = false;
    const finish = (w) => { off(); timers.clearTimeout(timer); job.done = true; resolve(w); };
    const check = async () => {
      if (job.done) return;
      if (busy) return void (again = true);
      busy = true;
      const fresh = (await clientList(x11, atoms).catch(() => [])).filter((w) => !before.has(w));
      const ok = [];
      for (const w of fresh) {
        const shaped = await isProgramWindow(x11, atoms, w, rules);
        const owned = await ownsWindow(x11, atoms, w, rules.record, rules.owner);
        if (shaped && owned) ok.push(w);
        else if (owned) job.sawOwn = true;
        else if (shaped) job.sawOutside = true;
      }
      if (ok.length > 1) job.sawOwn = true;
      busy = false;
      if (job.done) return;
      if (job.aborted || ok.length > 1) finish(null);
      else if (ok.length === 1) finish(ok[0]);
      else if (again) { again = false; void check(); }
    };
    const off = x11.onEvent((e) => { if (e.type === "property" && e.window === x11.root && e.atom === atoms._NET_CLIENT_LIST) void check(); });
    const timer = timers.setTimeout(() => finish(null), deadlineMs);
    job.stop = () => { if (!job.done) finish(null); };
    void check();
  });
}
