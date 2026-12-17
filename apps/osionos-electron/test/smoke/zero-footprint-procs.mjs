// Process snapshots for the zero-footprint gate: which processes belong to ONE test copy of the
// app, what role each plays, and what each costs. Linux reads /proc, macOS reads ps/lsof/footprint.
// Caveat: ownership is a marker, not a cgroup. Linux = the copy's throwaway HOME in a process
// environment, descendants by ppid, and any /opt-style binary started after launch; a Chromium
// helper that scrubbed its environment AND was re-parented to init before the first snapshot is
// missed (under-reports survivors). macOS = the bundle path in the command line; a helper that
// execs from outside the bundle is missed. The copy's own start-up pids are told apart from the
// user's by pid+start-time against a list taken before launch, so a recycled pid is not a match.
import { execFileSync } from "node:child_process";
import { readFileSync, readdirSync } from "node:fs";

const run = (cmd, args) => {
  try { return execFileSync(cmd, args, { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], timeout: 15000 }); } catch { return ""; }
};
const read = (path) => { try { return readFileSync(path, "latin1"); } catch { return ""; } };
export const roleOf = (cmdline) => (/--type=([a-z-]+)/.exec(cmdline) || [, "main"])[1];

// Field 22 of /proc/PID/stat is the start time in ticks: with the pid it names a process once.
function linuxStat(pid) {
  const raw = read(`/proc/${pid}/stat`);
  const rest = raw.slice(raw.lastIndexOf(")") + 2).split(" ");
  return rest.length > 19 ? { state: rest[0], ppid: Number(rest[1]), start: rest[19] } : null;
}
export function linuxAll() {
  const out = [];
  for (const name of readdirSync("/proc")) {
    if (!/^\d+$/.test(name)) continue;
    const st = linuxStat(name);
    if (st) out.push({ pid: Number(name), key: `${name}:${st.start}`, ...st });
  }
  return out;
}
const linuxStatusNum = (pid, field) => Number((new RegExp(`^${field}:\\s+(\\d+)`, "m").exec(read(`/proc/${pid}/status`)) || [, 0])[1]);
const linuxPssMb = (pid) => Number((/^Pss:\s+(\d+) kB/m.exec(read(`/proc/${pid}/smaps_rollup`)) || [, 0])[1]) / 1024;
function linuxFds(pid) {
  try { return readdirSync(`/proc/${pid}/fd`).length; } catch { return 0; }
}

// Everything on the machine that is the copy's: marker env, then descendants, to a fixpoint.
function linuxOwned({ home, before, rootPid }) {
  const all = linuxAll();
  const owned = new Set();
  for (const p of all) {
    if (before.has(p.key)) continue;
    if (p.pid === rootPid || read(`/proc/${p.pid}/environ`).includes(`HOME=${home}\0`)) owned.add(p.pid);
  }
  for (let grew = true; grew;) {
    grew = false;
    for (const p of all) if (!before.has(p.key) && !owned.has(p.pid) && owned.has(p.ppid)) { owned.add(p.pid); grew = true; }
  }
  return all.filter((p) => owned.has(p.pid));
}

function macAll() {
  const out = [];
  for (const line of run("ps", ["-A", "-ww", "-o", "pid=,ppid=,stat=,lstart=,command="]).split("\n")) {
    const m = /^\s*(\d+)\s+(\d+)\s+(\S+)\s+(\w+\s+\w+\s+\d+\s+[\d:]+\s+\d+)\s+(.*)$/.exec(line);
    if (m) out.push({ pid: Number(m[1]), ppid: Number(m[2]), state: m[3][0], key: `${m[1]}:${m[4]}`, cmd: m[5] });
  }
  return out;
}
const macFootprintMb = (pid) => {
  const m = /phys_footprint:\s*(\d+)\s*B/i.exec(run("footprint", ["-f", "bytes", "--noCategories", "-p", String(pid)]))
    || /(\d+)\s*B\b/.exec(run("footprint", ["-f", "bytes", "--noCategories", "-p", String(pid)]));
  return m ? Number(m[1]) / 1048576 : 0;
};
const macFds = (pid) => Math.max(0, run("lsof", ["-nP", "-p", String(pid)]).split("\n").length - 2);
const macThreads = (pid) => Number(run("ps", ["-M", "-p", String(pid)]).split("\n").filter(Boolean).length - 2) || 0;

export function takeBefore(platform) {
  return new Set((platform === "darwin" ? macAll() : linuxAll()).map((p) => p.key));
}

// ctx: { platform, home, bundle, before:Set, rootPid }. Returns the copy's processes with costs.
export function ownedProcesses(ctx) {
  if (ctx.platform === "darwin") {
    return macAll().filter((p) => !ctx.before.has(p.key) && p.cmd.includes(ctx.bundle)).map((p) => ({
      pid: p.pid, ppid: p.ppid, state: p.state, role: roleOf(p.cmd), threads: macThreads(p.pid), fds: macFds(p.pid), mem_mb: macFootprintMb(p.pid),
    }));
  }
  return linuxOwned(ctx).map((p) => ({
    pid: p.pid, ppid: p.ppid, state: p.state, role: roleOf(read(`/proc/${p.pid}/cmdline`).replaceAll("\0", " ")),
    threads: linuxStatusNum(p.pid, "Threads"), fds: linuxFds(p.pid), mem_mb: linuxPssMb(p.pid),
  }));
}

// Listening sockets that belong to the copy's pids (the debugging port is the harness's own and is
// reported separately by the caller). Caveat: lsof/ss need the pid to be visible to this user.
export function listeners(pids, platform) {
  const set = new Set(pids);
  const hits = [];
  if (platform === "darwin") {
    for (const kind of ["-iTCP -sTCP:LISTEN", "-iUDP"]) {
      for (const line of run("lsof", ["-nP", ...kind.split(" ")]).split("\n").slice(1)) {
        const f = line.trim().split(/\s+/);
        if (set.has(Number(f[1]))) hits.push(`${f[1]} ${f[f.length - 1] === "(LISTEN)" ? f[f.length - 2] : f[f.length - 1]}`);
      }
    }
    return hits;
  }
  for (const flag of ["-Htlnp", "-Hulnp", "-Hxlnp"]) {
    for (const line of run("ss", [flag]).split("\n")) {
      const m = /pid=(\d+)/.exec(line);
      if (m && set.has(Number(m[1]))) hits.push(`${m[1]} ${line.trim().split(/\s+/).slice(0, 5).join(" ")}`);
    }
  }
  return hits;
}

export const countByRole = (procs) => procs.reduce((acc, p) => ({ ...acc, [p.role]: (acc[p.role] || 0) + 1 }), {});
export const sameCounts = (a, b) => { const ka = Object.keys(a), kb = Object.keys(b); return ka.length === kb.length && ka.every((k) => a[k] === b[k]); };
export const mainProc = (procs) => procs.find((p) => p.role === "main");
