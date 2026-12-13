// MS10: the ssh children a machine link leaves alive when the app is killed hard. Each link keeps
// `machines/<id>.pids` current; the next launch reads every such file before any link exists and
// kills the pids that are still our ssh for that machine, then forgets the files.
// Caveat: a pid that exits and is reused by another ssh for the same machine between the check
// and the kill is killed too (a race of microseconds); a pid reused by anything else is spared.
// Caveat: Windows has no reader here, so the reaper spares every pid there (unverified platform).
import { execFile } from "node:child_process";
import { chmodSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";

const PID_FILE = /^([A-Za-z0-9_-]{1,64})\.pids$/;
const PS_TIMEOUT_MS = 2000;

export const pidFile = (dataDir, id) => join(dataDir, "machines", `${id}.pids`);

export function recordPids(dataDir, id, pids) {
  const file = pidFile(dataDir, id);
  if (pids.length === 0) { rmSync(file, { force: true }); return; }
  const dir = join(dataDir, "machines");
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  chmodSync(dir, 0o700);
  writeFileSync(file, pids.map((pid) => `${pid}\n`).join(""), { mode: 0o600 });
  chmodSync(file, 0o600);
}

function readProc(pid) {
  try {
    const argv = readFileSync(`/proc/${pid}/cmdline`, "utf8").split("\0");
    return argv[argv.length - 1] === "" ? argv.slice(0, -1) : argv;
  } catch {
    return null;
  }
}

// Caveat: ps prints argv joined by spaces, so an argument with a space splits in two; ours carry
// none in argv[0] or the alias, so the match is unaffected.
function readPs(pid) {
  return new Promise((resolve) => {
    execFile("ps", ["-ww", "-o", "command=", "-p", String(pid)], { timeout: PS_TIMEOUT_MS }, (error, out) => {
      const line = error ? "" : String(out).trim();
      resolve(line ? line.split(/\s+/) : null);
    });
  });
}

/** The pid's argv, or null when it is gone or unreadable. */
export async function readCmdline(pid, platform = process.platform) {
  if (platform === "linux") return readProc(pid);
  if (platform === "win32") return null;
  return readPs(pid);
}

const isOurSsh = (argv, id) =>
  Array.isArray(argv) && ["ssh", "ssh.exe"].includes(basename(argv[0] ?? "")) && argv.includes(`HostKeyAlias=asap-${id}`);

function listedPids(file) {
  return readFileSync(file, "utf8").split("\n").filter((line) => /^[1-9]\d{0,9}$/.test(line)).map(Number);
}

async function reapOne(pid, id, { platform, read, kill }) {
  if (!isOurSsh(await read(pid, platform), id)) return false;
  try {
    kill(pid, "SIGKILL");
    return true;
  } catch {
    return false;
  }
}

/** Kills every listed pid that is still our ssh; returns the pids it killed. */
export async function reapOrphans(dataDir, options = {}) {
  const { platform = process.platform, readCmdline: read = readCmdline, kill = process.kill.bind(process) } = options;
  const dir = join(dataDir, "machines");
  let names;
  try { names = readdirSync(dir); } catch { return []; }
  const killed = [];
  for (const name of names) {
    const id = PID_FILE.exec(name)?.[1];
    if (!id) continue;
    const file = join(dir, name);
    for (const pid of listedPids(file)) if (await reapOne(pid, id, { platform, read, kill })) killed.push(pid);
    rmSync(file, { force: true });
  }
  return killed;
}
