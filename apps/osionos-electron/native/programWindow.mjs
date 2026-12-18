// Which window is the program's (devil ruling S9 PP4), and which window manager runs (PP12): the
// read-only half of a program pane. Nothing here changes a window.
//
// Caveat: the program's window is told apart by appearing in _NET_CLIENT_LIST after the launch,
// as a normal top-level (no WM_TRANSIENT_FOR) of another process, carrying the entry's window
// class. A program that opens two such windows at once, or one that maps its window under another
// class, is left outside ("opened_outside") rather than guessed; one that never names a class is
// never held. "no_new_window" means no new client at all; a window another program opened meanwhile
// turns it into "opened_outside", and a tray-only program is not told apart from a slow one.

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

// Caveat: a process that exited but was not reaped yet (a zombie) still counts as running, so a
// tab waits out the search for its program's next window; gio's children are reaped by init at once.
export function processRunning(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return e.code === "EPERM";
  }
}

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

/** PP4: a window main may hold for an entry of class `cls`; with `fromPid`, only that process's. */
export async function isProgramWindow(x11, atoms, w, { cls, ownPid, isHeld, fromPid }) {
  if (!cls || isHeld(w)) return false;
  const read = (prop, type) => x11.getProperty(w, prop, type).then((p) => p.values, () => null);
  const [pid, type, transient, wmClass] = await Promise.all([
    read(atoms._NET_WM_PID, XA_CARDINAL), read(atoms._NET_WM_WINDOW_TYPE, XA_ATOM), read(WM_TRANSIENT_FOR, XA_WINDOW), read(WM_CLASS, XA_STRING),
  ]);
  if (!pid?.length || !pid[0] || pid[0] === ownPid || (fromPid !== undefined && pid[0] !== fromPid)) return false;
  if (!type || (type.length && !type.includes(atoms._NET_WM_WINDOW_TYPE_NORMAL))) return false;
  if (transient === null || transient.length) return false;
  return Buffer.from(wmClass ?? []).toString("latin1").toLowerCase().split("\0").includes(cls.toLowerCase());
}

export async function clientList(x11, atoms) {
  const list = await x11.getProperty(x11.root, atoms._NET_CLIENT_LIST, XA_WINDOW);
  return list.format === 32 ? list.values : [];
}

/** Resolves the one new program window, or null when none or several came before `deadlineMs`
 *  or the job was aborted; `job.sawNew` says whether any new client came at all. A client-list change that lands while a check runs is checked again
 *  right after it, never dropped. `job.stop()` ends the search at once. */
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
      if (fresh.length) job.sawNew = true;
      const ok = [];
      for (const w of fresh) if (await isProgramWindow(x11, atoms, w, rules)) ok.push(w);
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
