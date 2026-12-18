// LP1 / QC1 on Linux: which process a launch made. programEnv gives each launch a random token;
// gio-launch-desktop sets GIO_LAUNCHED_DESKTOP_FILE_PID to its own pid and then execs the program,
// so the launched program is the one process that carries the token with that variable equal to
// its own pid. /proc is read stat first, environ only for a process started after the launch,
// every read async. Anything but exactly one such process is a handoff: never held, never asked.
// Records live in main's memory only, never in the page.
// Caveat: the first read that finds a self-equal carrier decides. A program that later starts a
// second desktop entry through gio with the same token would make two, but by then the record
// is taken; that second process is a child, never the record, so the error is under-holding.

import { promises as fs } from "node:fs";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

export const LAUNCH_TOKEN = "ASAP_LAUNCH_TOKEN";
export const SELF_PID = "GIO_LAUNCHED_DESKTOP_FILE_PID";
// Caveat: a program that execs between two reads is recorded up to this much late.
const RECORD_POLL_MS = 100;
// Caveat: /proc start times are in clock ticks, taken as 100 a second (USER_HZ on every mainline
// Linux build). Another value moves the "started after the launch" line: too early reads more
// environs, too late misses the program and the launch becomes a handoff.
const TICKS_PER_S = 100;
const PF_KTHREAD = 0x200000;
const PROC = "/proc";

/** {state, start, kernel} of a /proc/<pid>/stat line; the command name may hold ")" and spaces. */
export function parseStat(text) {
  const line = String(text);
  const end = line.lastIndexOf(")");
  if (end < 0) return null;
  const fields = line.slice(end + 2).split(" ");
  const start = Number(fields[19]);
  const flags = Number(fields[6]);
  if (!fields[0] || !Number.isInteger(start) || !Number.isInteger(flags)) return null;
  return { state: fields[0], start, kernel: (flags & PF_KTHREAD) !== 0 };
}

export const readStat = (pid, procDir = PROC) =>
  fs.readFile(path.join(procDir, String(pid), "stat"), "utf8").then(parseStat, () => null);

export const readBootId = (procDir = PROC) =>
  fs.readFile(path.join(procDir, "sys/kernel/random/boot_id"), "utf8").then((t) => t.trim() || null, () => null);

/** The clock tick just before now, so a process started at it or after it is "after the launch". */
export async function launchTick(procDir = PROC) {
  const text = await fs.readFile(path.join(procDir, "uptime"), "utf8").catch(() => "");
  const seconds = Number(text.split(" ")[0]);
  return text && Number.isFinite(seconds) ? Math.floor(seconds * TICKS_PER_S) - 1 : null;
}

const unreadable = (e) => e.code === "EACCES" || e.code === "EPERM";

/** The process's real uid from its status, which every user may read; null when it cannot be read. */
async function realUid(pid, procDir) {
  const text = await fs.readFile(path.join(procDir, String(pid), "status"), "utf8").catch(() => "");
  const uid = Number(/^Uid:\s+(\d+)/m.exec(text)?.[1]);
  return Number.isInteger(uid) ? uid : null;
}

/** The token's carriers among this user's processes started at tick `after` or later. `selfEqual`
 *  are those whose SELF_PID is their own pid; `unreadable` counts environs the kernel refused to a
 *  process of this user (non-dumpable, a setuid sandbox keeps the real uid). A process gone between
 *  its reads counts as nothing.
 *  Caveat: another user's process is skipped, so a program that reaches root through a broker that
 *  keeps the environment (`sudo -E`) is not waited for: its window is never held anyway (another
 *  pid), only the reason may say ended_without_window before it maps. */
export async function scanCarriers({ token, after, procDir = PROC }) {
  const names = await fs.readdir(procDir).catch(() => []);
  const out = { carriers: [], selfEqual: [], unreadable: 0 };
  const own = `${LAUNCH_TOKEN}=${token}`;
  await Promise.all(names.filter((name) => /^\d+$/.test(name)).map(async (name) => {
    const stat = await readStat(name, procDir);
    if (!stat || stat.kernel || stat.start < after) return;
    const environ = await fs.readFile(path.join(procDir, name, "environ")).catch((e) => (unreadable(e) ? false : null));
    if (environ === false) {
      const uid = await realUid(name, procDir);
      if (uid === null || uid === process.getuid()) out.unreadable++;
      return;
    }
    const vars = environ?.toString("utf8").split("\0") ?? [];
    if (!vars.includes(own)) return;
    out.carriers.push(Number(name));
    if (vars.includes(`${SELF_PID}=${name}`)) out.selfEqual.push({ pid: Number(name), start: stat.start });
  }));
  return out;
}

/** QC1: `{record}` (frozen {id, name, pid, start, bootId, token, after}) or `{handoff}`. An
 *  unreadable environ is never a hit, so a launch whose only carrier hides it is a handoff.
 *  T-LP12a: a read that finds no carrier at all answers at once. The launcher is spawned before
 *  this runs and spawn returns after exec, so a program still on its way carries the token.
 *  Caveat: an unrelated non-dumpable process started since the launch keeps it reading the full
 *  wait; a program a service starts later (D-Bus activation) is a handoff, which it is anyway.
 *  A wrapper that sets the self-equal pid and then forks the real program is recorded as the
 *  wrapper, not handed off (QC1 wants a handoff): the child's windows never match the record, so
 *  nothing is held and the tab says opened_outside or no_new_window instead of handoff. */
export async function recordLaunch({ id, name, token, after, procDir = PROC, waitMs, wait = sleep }) {
  const bootId = await readBootId(procDir);
  if (!bootId || after === null) return { handoff: "no_proc" };
  for (let waited = 0; ; waited += RECORD_POLL_MS) {
    const found = await scanCarriers({ token, after, procDir });
    if (found.selfEqual.length > 1) return { handoff: "many_processes" };
    if (found.selfEqual.length === 1) {
      const [{ pid, start }] = found.selfEqual;
      return { record: Object.freeze({ id, name, pid, start, bootId, token, after }) };
    }
    const nothingLeft = found.carriers.length === 0 && found.unreadable === 0;
    if (nothingLeft || waited >= waitMs) return { handoff: "no_new_process" };
    await wait(RECORD_POLL_MS);
  }
}

/** LP4: the recorded process still runs: its pid is there, not a zombie, with the same start time. */
export async function recordRuns(record, procDir = PROC) {
  const stat = await readStat(record.pid, procDir);
  return !!stat && !/^[ZXx]$/.test(stat.state) && stat.start === record.start;
}

/** LP12: any process of this launch may still map a window. An unreadable environ counts as one.
 *  Caveat: so does any unrelated non-dumpable process of this user, or one whose uid cannot be
 *  read, started since the launch; the find then waits out its full time (late report, never a
 *  wrong one). A child that rewrites its environ (setproctitle) is not seen, so a launch whose
 *  wrapper exits early can say ended_without_window while that child still starts; nothing is
 *  held either way. */
export async function carrierAlive(record, procDir = PROC) {
  const found = await scanCarriers({ token: record.token, after: record.after, procDir });
  return found.carriers.length > 0 || found.unreadable > 0;
}
