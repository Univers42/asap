// What the machines smoke reads from /proc: the app's ssh children, a sampler that catches one that
// lived only a moment, and the TCP listeners the app itself owns (the fixture's sshds listen too, in
// the same namespace, so a count of every listener would always fail).
// Caveat: the sampler looks every 50 ms; an ssh or ssh-keyscan that lived less than that between two
// looks is not seen (under-reports). A listener is "the app's" when its socket inode is held open by
// Electron's main process or one of its descendants; a listener handed to an unrelated process is
// not counted.
import { readFileSync, readdirSync, readlinkSync } from "node:fs";

const read = (path) => { try { return readFileSync(path, "utf8"); } catch { return ""; } };
const pids = () => readdirSync("/proc").filter((name) => /^\d+$/.test(name));
const argsOf = (pid) => read(`/proc/${pid}/cmdline`).split("\0").filter(Boolean).join(" ");
const parentOf = (pid) => /^PPid:\s+(\d+)/m.exec(read(`/proc/${pid}/status`))?.[1];

// Every ssh client process running now, with its arguments.
export const sshProcesses = () => pids()
  .map((pid) => ({ pid: Number(pid), comm: read(`/proc/${pid}/comm`).trim(), args: argsOf(pid) }))
  .filter((proc) => proc.comm === "ssh" || proc.comm === "ssh-keyscan");

// Records every ssh/ssh-keyscan pid it sees until stop(), apart from the ones running at start.
export function sshSampler() {
  const before = new Set(sshProcesses().map((proc) => proc.pid));
  const seen = new Map();
  const timer = setInterval(() => {
    for (const proc of sshProcesses()) if (!before.has(proc.pid)) seen.set(proc.pid, `${proc.comm}: ${proc.args.slice(0, 160)}`);
  }, 50);
  return { stop() { clearInterval(timer); return [...seen.values()]; } };
}

const electronMain = () => pids().find((pid) => /electron\/dist\/electron/.test(argsOf(pid)) && !/--type=/.test(argsOf(pid)));

function descendants(root) {
  const children = new Map();
  for (const pid of pids()) {
    const parent = parentOf(pid);
    if (!children.has(parent)) children.set(parent, []);
    children.get(parent).push(pid);
  }
  const all = [];
  for (const queue = [root]; queue.length;) {
    const pid = queue.shift();
    all.push(pid);
    queue.push(...(children.get(pid) ?? []));
  }
  return all;
}

function socketInodes(pid) {
  let fds = [];
  try { fds = readdirSync(`/proc/${pid}/fd`); } catch { return []; }
  return fds.map((fd) => { try { return /^socket:\[(\d+)\]$/.exec(readlinkSync(`/proc/${pid}/fd/${fd}`))?.[1]; } catch { return undefined; } }).filter(Boolean);
}

// LISTEN sockets held by the app's process tree, minus the debugging port this driver itself uses.
export function appListeners(debugPort = 9222) {
  const main = electronMain();
  if (!main) return { main: null, listeners: [] };
  const owned = new Set(descendants(main).flatMap(socketInodes));
  const hexPort = `:${debugPort.toString(16).toUpperCase().padStart(4, "0")}`;
  const listeners = ["tcp", "tcp6"].flatMap((family) => read(`/proc/net/${family}`).trim().split("\n").slice(1))
    .map((line) => line.trim().split(/\s+/))
    .filter((col) => col[3] === "0A" && owned.has(col[9]) && !col[1].endsWith(hexPort))
    .map((col) => col[1]);
  return { main, listeners };
}

export const stopApp = () => { const main = electronMain(); if (main) process.kill(Number(main), "SIGTERM"); };
