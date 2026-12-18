// LP2 / LP3 / LP13 / QC3: whether a window belongs to the one process a launch recorded, and
// whether a tab may ask it to close. Holding, following and closing all go through ownsWindow, so
// a window from a program that was already running, or from a reused pid, is never held or asked.
// Caveat: a program that writes no WM_CLIENT_MACHINE, or writes a name other than os.hostname()
// (a fully qualified one), is refused: it opens outside rather than being held on a guess. One
// that writes no _NET_WM_PID is owned only when the X server names its client pid (XRes ≥ 1.2, a
// local socket); on a server without XRes, or over TCP, it opens outside.

import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { carrierAlive, readBootId, recordRuns } from "./launchRecord.mjs";
import { windowClientPid } from "./x11Res.mjs";
import { clientMessage } from "./x11Wire.mjs";

const PROC = "/proc";
const XA_CARDINAL = 6;
const XA_STRING = 31;
const XA_ATOM = 4;
const XA_WINDOW = 33;
const WM_CLIENT_MACHINE = 36;
const WM_TRANSIENT_FOR = 68;

/** LP13: `pid` lives in main's pid namespace, so a pid the X server reports means the same process.
 *  Caveat: a namespace link main cannot read (a non-dumpable process) counts as another namespace,
 *  so that window opens outside. */
export async function sameNamespace(pid, procDir = PROC) {
  const ns = (who) => fs.readlink(path.join(procDir, String(who), "ns/pid"));
  try {
    const [theirs, ours] = await Promise.all([ns(pid), ns("self")]);
    return theirs === ours;
  } catch {
    return false;
  }
}

/** The reads ownsWindow needs, from the real /proc and X server unless a test overrides one. */
export const ownerDeps = ({ procDir = PROC, ...over } = {}) => ({
  runs: (record) => recordRuns(record, procDir),
  carrierAlive: (record) => carrierAlive(record, procDir),
  bootId: () => readBootId(procDir),
  host: os.hostname(),
  clientPid: windowClientPid,
  sameNamespace: (pid) => sameNamespace(pid, procDir),
  ...over,
});

const values = (x11, window, prop, type) => x11.getProperty(window, prop, type).then((p) => p.values, () => null);
const machineOf = (bytes) => (bytes?.length ? Buffer.from(bytes).toString("latin1").replace(/\0+$/, "") : null);

/** LP2: `window` is the recorded process's, on this host, and that process still runs this boot.
 *  LP3: when the X server names the client's pid, it must be the same pid in our namespace; a
 *  window that writes no _NET_WM_PID is owned only on the X server's word (U3), never guessed. */
export async function ownsWindow(x11, atoms, window, record, deps) {
  if (!record || !(record.pid > 0)) return false;
  const [pid, machine] = await Promise.all([
    values(x11, window, atoms._NET_WM_PID, XA_CARDINAL), values(x11, window, WM_CLIENT_MACHINE, XA_STRING),
  ]);
  if (!pid || (pid.length && pid[0] !== record.pid) || machineOf(machine) !== deps.host) return false;
  const [client, runs, bootId] = await Promise.all([deps.clientPid(x11, window), deps.runs(record), deps.bootId()]);
  if (client === null ? !pid.length : client !== record.pid || !(await deps.sameNamespace(client))) return false;
  return runs && bootId === record.bootId;
}

/** QC3: a window a tab (and later the quit box) may ask to close: owned, top-level, and listing
 *  WM_DELETE_WINDOW. Anything else is released, never asked. */
export async function isCloseTarget(x11, atoms, window, record, deps) {
  const [transient, protocols] = await Promise.all([
    values(x11, window, WM_TRANSIENT_FOR, XA_WINDOW), values(x11, window, atoms.WM_PROTOCOLS, XA_ATOM),
  ]);
  if (transient === null || transient.length || !protocols?.includes(atoms.WM_DELETE_WINDOW)) return false;
  return ownsWindow(x11, atoms, window, record, deps);
}

/** QC3: the one close request a tab sends: WM_DELETE_WINDOW, never _NET_CLOSE_WINDOW. */
export const askToClose = (x11, atoms, window) =>
  x11.sendEvent(window, 0, clientMessage(window, atoms.WM_PROTOCOLS, atoms.WM_DELETE_WINDOW));
