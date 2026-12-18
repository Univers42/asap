// A child ASAP starts dies with main, even when main is SIGKILLed (finding ZF-02, ruling
// apps-one-runtime OR38(c)): a watchdog shell kills the child's process group on main's death,
// and a record of the child lets the next start kill a copy the watchdog missed.
// One mechanism on macOS and Linux, not setpriv --pdeathsig on Linux: pdeathsig reaches neither
// the child's children nor a system without util-linux, and one path is the one the tests run.
import { execFile } from "node:child_process";
import { chmodSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { promisify } from "node:util";

const run = promisify(execFile);
const PROBE_TIMEOUT_MS = 2000;

// The shell moves main's end of the stdin socket to a background reader, then execs the child, so
// the child keeps the spawned pid. Spawned detached, the child leads its own group (pgid = $$);
// main's end is close-on-exec, so no later child holds it, and main's death is EOF for the reader,
// which kills the group at once. SQLite survives SIGKILL; a clean stop still sends SIGTERM first.
// Caveat: a descendant that calls setsid or setpgid leaves the group and survives this kill and the
// sweep (router-lifetime.test.js shows it); the router starts no process.
// Caveat: a SIGKILL of the reader alone leaves the child running until the next start's sweep, and
// the dead reader stays a zombie of the child until the child exits.
// Caveat: a process that forks main without exec holds main's end and delays the EOF until it exits.
export const WATCHDOG_SCRIPT = 'exec 3<&0; (read -r _; kill -s KILL -- -$$) <&3 3<&- & exec "$0" "$@" </dev/null 3<&-';

// The spawn plan for [command, args]: Windows has no /bin/sh and is outside OR38, so it starts bare.
export function watchedCommand(command, args, platform) {
  if (platform === "win32") return { command, args, detached: false, stdin: "ignore" };
  return { command: "/bin/sh", args: ["-c", WATCHDOG_SCRIPT, command, ...args], detached: true, stdin: "pipe" };
}

// Field 22 of /proc/<pid>/stat (start time in clock ticks); the name in field 2 may hold ") ".
export const statStartTime = (text) => text.slice(text.lastIndexOf(")") + 2).split(" ")[19] ?? null;
export const bootSeconds = (text) => /\bsec = (\d+)/.exec(text)?.[1] ?? null;

function linuxIdentity(pid) {
  try {
    const start = statStartTime(readFileSync(`/proc/${pid}/stat`, "utf8"));
    const boot = readFileSync("/proc/sys/kernel/random/boot_id", "utf8").trim();
    return start && boot ? { start, boot } : null;
  } catch { return null; } // no such process: nothing to name
}

// Caveat: lstart has one-second resolution, so a pid reused within the recorded second still
// matches; kern.boottime moves when the clock is stepped, and a ps or sysctl slower than 2 s
// reads as no process. Both of those spare the process, never kill another.
async function macIdentity(pid) {
  const options = { timeout: PROBE_TIMEOUT_MS, env: { LC_ALL: "C", TZ: "UTC" } };
  try {
    const [ps, clock] = await Promise.all([run("/bin/ps", ["-o", "lstart=", "-p", String(pid)], options), run("/usr/sbin/sysctl", ["-n", "kern.boottime"], options)]);
    const start = ps.stdout.trim();
    const boot = bootSeconds(clock.stdout);
    return start && boot ? { start, boot } : null;
  } catch { return null; } // ps exits 1 for a pid no process holds
}

// { start, boot } naming one process across pid reuse and reboots, or null.
export async function readIdentity(pid, platform = process.platform) {
  if (platform === "linux") return linuxIdentity(pid);
  if (platform === "darwin") return macIdentity(pid);
  return null;
}

const signallable = (pid) => Number.isSafeInteger(pid) && pid > 1; // 0 and -1 would reach main's group or every process

export async function recordProcess(file, pid, { platform = process.platform, identify = readIdentity } = {}) {
  if (!signallable(pid)) return;
  const identity = await identify(pid, platform);
  if (!identity) return;
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  chmodSync(dirname(file), 0o700);
  writeFileSync(file, JSON.stringify({ pid, start: identity.start, boot: identity.boot }), { mode: 0o600 });
  chmodSync(file, 0o600);
}

function parseRecord(text) {
  try {
    const { pid, start, boot } = JSON.parse(text);
    const named = typeof start === "string" && start !== "" && typeof boot === "string" && boot !== "";
    return signallable(pid) && named ? { pid, start, boot } : null;
  } catch { return null; } // torn or foreign text: not a record
}

// Kills the process group a record names when pid, start time and boot id still match, removes the
// record, and returns the pids it killed. No record costs one failed open.
export async function sweepRecord(file, { platform = process.platform, identify = readIdentity, kill = (pid, signal) => process.kill(pid, signal) } = {}) {
  let text;
  try { text = readFileSync(file, "utf8"); } catch (e) {
    if (e.code !== "ENOENT") console.error(`[lifetime] ${file}: ${e.message}`);
    return [];
  }
  rmSync(file, { force: true });
  const recorded = parseRecord(text);
  if (!recorded) return [];
  const now = await identify(recorded.pid, platform);
  if (now?.start !== recorded.start || now?.boot !== recorded.boot) return [];
  try { kill(-recorded.pid, "SIGKILL"); } catch (e) {
    if (e.code !== "ESRCH") console.error(`[lifetime] kill ${recorded.pid}: ${e.message}`);
    return [];
  }
  return [recorded.pid];
}
