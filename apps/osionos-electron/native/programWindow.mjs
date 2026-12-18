// Which window is the program's (devil ruling S9 PP4, LP2, LP7, LP10, LP11), and which window
// manager runs (PP12): the read-only half of a program pane. Nothing here changes a window.
//
// Caveat: the program's window is told apart by appearing in _NET_CLIENT_LIST after the launch and
// being owned by the one process the launch recorded (programOwner.mjs). It must be a normal
// top-level, or a lone dialog whose leader that process never showed (LP10), and carry the class
// the entry declared; a class guessed from Exec, or none, is not asked for (LP11). A terminal entry
// needs any class but always a normal top-level: LP7 swaps the class rule only. A program that opens two such windows at once, maps its window
// under a class it did not declare, or opens a dialog of a window it already shows, is left
// outside ("opened_outside") rather than guessed. "opened_outside" needs a fresh window the
// launched process owns, or one of the entry's class from another owner (for a terminal entry, any
// normal window with a class, so another program opened meanwhile reads as the hand-off LP8
// names, and is reported as "handoff" once the launched terminal has ended); any other new window leaves "no_new_window", which does not tell a tray-only program
// from a slow one.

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

const read = (x11, w, prop, type) => x11.getProperty(w, prop, type).then((p) => p.values, () => null);
const classNames = (values) => Buffer.from(values ?? []).toString("latin1").toLowerCase().split("\0").filter(Boolean);

/** LP7 / LP11: whether a window's class lets the entry `match` (systemApps.windowMatch) hold it. */
function classFits(match, names) {
  if (match?.terminal) return names.length > 0;
  return !(match?.declared && match.cls) || names.includes(match.cls.toLowerCase());
}

/** PP4: a top-level with no type or a NORMAL one, never a dialog. */
function isMainShaped(atoms, { type, transient }) {
  if (type === null || transient === null || transient.length) return false;
  return !type.includes(atoms._NET_WM_WINDOW_TYPE_DIALOG) && (!type.length || type.includes(atoms._NET_WM_WINDOW_TYPE_NORMAL));
}

/** LP10: a transient or DIALOG-typed window of no other type.
 *  Caveat: a vendor type listed beside DIALOG (_KDE_NET_WM_WINDOW_TYPE_OVERRIDE) refuses it. */
function isDialogShaped(atoms, { type, transient }) {
  const kinds = [atoms._NET_WM_WINDOW_TYPE_NORMAL, atoms._NET_WM_WINDOW_TYPE_DIALOG];
  if (type === null || transient === null || !type.every((t) => kinds.includes(t))) return false;
  return transient.length > 0 || type.includes(atoms._NET_WM_WINDOW_TYPE_DIALOG);
}

/** LP10: the dialog's parent is none, the root, or a leader the record drew and never showed. */
async function parentFits(x11, atoms, parent, listed, rules) {
  if (!parent || parent === x11.root) return true;
  if (listed.includes(parent)) return false;
  const attributes = await x11.getWindowAttributes(parent).catch(() => null);
  return attributes !== null && !attributes.viewable && ownsWindow(x11, atoms, parent, rules.record, rules.owner);
}

async function windowFacts(x11, atoms, w, rules) {
  const [pid, type, transient, wmClass] = await Promise.all([
    read(x11, w, atoms._NET_WM_PID, XA_CARDINAL), read(x11, w, atoms._NET_WM_WINDOW_TYPE, XA_ATOM), read(x11, w, WM_TRANSIENT_FOR, XA_WINDOW), read(x11, w, WM_CLASS, XA_STRING),
  ]);
  const [owned, client] = await Promise.all([ownsWindow(x11, atoms, w, rules.record, rules.owner), rules.owner.clientPid(x11, w).catch(() => null)]);
  return { w, pid, type, transient, client, names: classNames(wmClass), held: rules.isHeld(w), owned };
}

/** Sorts the fresh windows: the ones the record may have held (`ok`), and whether the recorded
 *  process drew another (`sawOwn`) or another owner drew one of the entry's shape (`sawOutside`).
 *  LP10's "only window of that pid" takes the pid from _NET_WM_PID or the X server (XRes).
 *  Caveat: it counts listed windows; a viewable NORMAL window the manager has not listed yet, or
 *  lists after the hold, is not seen. */
async function sortFresh(x11, atoms, fresh, listed, rules) {
  const facts = [];
  for (const w of fresh) {
    const f = await windowFacts(x11, atoms, w, rules);
    if (f.pid?.[0] !== rules.ownPid) facts.push(f);
  }
  const ofRecord = facts.filter((f) => f.owned || f.pid?.[0] === rules.record.pid || f.client === rules.record.pid).length;
  const sorted = { ok: [], sawOwn: false, sawOutside: false };
  for (const f of facts) {
    if (f.owned) {
      const lone = !rules.match?.terminal && ofRecord === 1 && isDialogShaped(atoms, f) && (await parentFits(x11, atoms, f.transient[0], listed, rules));
      if (!f.held && classFits(rules.match, f.names) && (isMainShaped(atoms, f) || lone)) sorted.ok.push(f.w);
      else sorted.sawOwn = true;
    } else if (!f.held && isMainShaped(atoms, f) && (rules.match?.terminal ? f.names.length > 0 : Boolean(rules.match?.cls) && f.names.includes(rules.match.cls.toLowerCase()))) {
      sorted.sawOutside = true;
    }
  }
  return sorted;
}

export async function clientList(x11, atoms) {
  const list = await x11.getProperty(x11.root, atoms._NET_CLIENT_LIST, XA_WINDOW);
  return list.format === 32 ? list.values : [];
}

/** Resolves the one new program window `rules.record`'s process owns, or null when none or several
 *  came before `deadlineMs` or the job was aborted. `job.sawOwn` says whether the recorded process
 *  mapped a window that is not held (another class, a dialog of a shown window, two at once),
 *  `job.sawOutside` whether one of the entry's shape came from another owner. A client-list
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
      const listed = await clientList(x11, atoms).catch(() => []);
      const { ok, sawOwn, sawOutside } = await sortFresh(x11, atoms, listed.filter((w) => !before.has(w)), listed, rules);
      if (sawOwn || ok.length > 1) job.sawOwn = true;
      if (sawOutside) job.sawOutside = true;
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
