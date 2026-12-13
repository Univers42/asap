// One link per machine (DESIGN §4.3–§4.4, machines-ssh ruling MS6–MS13): it owns the ssh child
// and its SFTP session, sweeps the routes in the background, and is the only place an op waits on
// the network. Ops never start a sweep and never wait more than 5 s for one; a ready link answers
// each op inside 10 s or loses its child.
import { spawn as nodeSpawn } from "node:child_process";
import { fsFail } from "./.generated/hostfs/fs-errors.mjs";
import { createLimiter } from "./hostFsLimits.mjs";
import { recordPids } from "./machinePids.mjs";
import { sweepRoutes } from "./machineSweep.mjs";
import { dataDirRefused, knownHostsPath, sshArgv, writeKnownHosts } from "./sshArgv.mjs";
import { resolveSsh, sshEnv, startAttempt, stopChild } from "./sshChild.mjs";

// Caveat: fixed budgets. A remote op that is slow but alive (a large read over a thin link) past
// 10 s is treated as a hung link and its child killed: false kills, never a hang. A resume ping
// slower than 3 s does the same.
export const LINK_LIMITS = Object.freeze({
  wait: 5000, opDeadline: 10000, pingDeadline: 3000, connectEvery: 10000,
  backoffFirst: 1000, backoffMax: 30000, ops: 2,
});

// States no retry can change: a refused pin (MS17), no ssh binary, a data folder ssh cannot be
// given safely (MS6). `needs-key` and `no-sftp` wait for connect(): each retry is a failed login
// in the server's log, and fail2ban's default jail bans after 5.
const TERMINAL = new Set(["key-changed", "no-ssh", "unsupported"]);
const SYSTEM_TIMERS = { now: () => Date.now(), setTimeout: (fn, ms) => setTimeout(fn, ms), clearTimeout: (id) => clearTimeout(id) };
const interrupted = () => fsFail("Interrupted");

function refusedRecord(machine, dataDir) {
  if (dataDirRefused(dataDir) || !Array.isArray(machine?.ssh?.routes)) return true;
  try {
    const pins = knownHostsPath(dataDir, machine.id);
    for (const route of machine.ssh.routes) sshArgv(machine, route, pins);
    return false;
  } catch {
    return true;
  }
}

function withDeadline(work, { ms, timers, onMiss }) {
  return new Promise((resolve, reject) => {
    const timer = timers.setTimeout(() => { onMiss(); reject(interrupted()); }, ms);
    Promise.resolve(work).then(resolve, reject).finally(() => timers.clearTimeout(timer));
  });
}

/**
 * `extraArgs` go before the ruled argv and exist for the tests' `-F <fixture config>` only;
 * production passes none, so the dialed argv is exactly `sshArgv(...)`.
 */
export function createMachineLink(options) {
  const { machine, dataDir, spawn = nodeSpawn, timers = SYSTEM_TIMERS, env = process.env } = options;
  const { extraArgs = [], sshPath = resolveSsh({ env }), limits = LINK_LIMITS } = options;
  const listeners = new Set();
  const waiters = new Set();
  // pid → its close, so stop() returns only after the last pid-file write (MS10).
  // Caveat: stop() waits on 'close' with no deadline; a grandchild holding ssh's pipes would
  // stall it forever. The ruled argv (MS4) allows no ProxyCommand, so ssh forks none.
  const livePids = new Map();
  const limiter = createLimiter(limits.ops);
  let status = { state: "connecting", route: null };
  let current = null;
  let sweep = null;
  let retryTimer = null;
  let failures = 0;
  let lastReset = -Infinity;
  let stopped = false;

  const publish = (state, route = null) => {
    if (status.state === state && status.route === route) return;
    status = { state, route };
    for (const listener of listeners) listener({ ...status });
  };
  const settleWaiters = (settle) => {
    for (const waiter of waiters) { timers.clearTimeout(waiter.timer); settle(waiter); }
    waiters.clear();
  };

  // The pid file is what the next launch's reaper reads (MS10). A write that fails leaves only
  // the reaper short of a pid; the link itself keeps working, so the error stops here.
  const writePids = () => {
    try { recordPids(dataDir, machine.id, [...livePids.keys()]); } catch { /* reaper best effort, see above */ }
  };
  const track = (child) => {
    if (!child?.pid) return;
    const closed = new Promise((resolve) => child.once("close", resolve));
    livePids.set(child.pid, closed.then(() => { livePids.delete(child.pid); writePids(); }));
    writePids();
  };

  const dial = (route, pins) => {
    const handle = startAttempt({
      spawn, command: sshPath, args: [...extraArgs, ...sshArgv(machine, route, pins)],
      env: sshEnv(env), onLost: () => lost(handle),
    });
    track(handle.child);
    return handle;
  };

  const scheduleRetry = () => {
    const delay = Math.min(limits.backoffFirst * 2 ** failures, limits.backoffMax);
    failures += 1;
    retryTimer = timers.setTimeout(() => { retryTimer = null; startSweep(false); }, delay);
  };
  const sweepFailed = (state) => {
    publish(state);
    settleWaiters((waiter) => waiter.reject(interrupted()));
    if (state === "offline" && !stopped) scheduleRetry();
  };
  const adopt = ({ attempt, route }) => {
    if (attempt.lost) { sweepFailed("offline"); return; }
    current = attempt;
    current.readyAt = timers.now();
    failures = 0;
    publish("ready", route.name);
    settleWaiters((waiter) => waiter.resolve(attempt.client));
  };

  function startSweep(visible) {
    if (stopped || sweep) return;
    let pins;
    try { pins = writeKnownHosts(dataDir, machine); } catch { sweepFailed("offline"); return; }
    if (visible) publish("connecting");
    const run = sweepRoutes({ routes: machine.ssh.routes, attempt: (route) => dial(route, pins), timers });
    sweep = run;
    run.done.then((result) => {
      if (sweep !== run) return;
      sweep = null;
      if (result.attempt) adopt(result);
      else sweepFailed(result.state);
    });
  }

  // One the server dropped within 10 s of ready backs off, so a server that accepts and hangs up
  // cannot spin the sweep.
  function lost(handle) {
    handle.lost = true;
    if (handle !== current) return;
    current = null;
    if (timers.now() - handle.readyAt >= limits.connectEvery) startSweep(true);
    else sweepFailed("offline");
  }
  // A child we kill for a missed deadline sweeps at once (ruling A5). It is detached before it
  // dies, so an op queued behind the miss waits for the new route instead of the dying session.
  const drop = (attempt) => {
    if (!attempt || attempt !== current) return;
    current = null;
    attempt.kill();
    startSweep(true);
  };

  const link = {
    state: () => ({ ...status }),

    onState(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },

    /** The ready session, or Interrupted after at most `limits.wait` ms (MS8). */
    client() {
      if (status.state === "ready" && current) return Promise.resolve(current.client);
      if (stopped || !sweep) return Promise.reject(interrupted());
      return new Promise((resolve, reject) => {
        const waiter = { resolve, reject };
        waiter.timer = timers.setTimeout(() => { waiters.delete(waiter); reject(interrupted()); }, limits.wait);
        waiters.add(waiter);
      });
    },

    /** Retry now, at most once per `limits.connectEvery` (MS16); a no-op while one runs. */
    connect() {
      if (stopped || TERMINAL.has(status.state) || status.state === "ready" || sweep) return;
      if (timers.now() - lastReset < limits.connectEvery) return;
      lastReset = timers.now();
      failures = 0;
      if (retryTimer !== null) { timers.clearTimeout(retryTimer); retryTimer = null; }
      startSweep(true);
    },

    /** After a resume or a network change (MS13): prove the session or replace it. */
    async ping() {
      const attempt = current;
      if (status.state !== "ready" || !attempt) { link.connect(); return link.state(); }
      const probe = withDeadline(attempt.client.realpath("."), { ms: limits.pingDeadline, timers, onMiss: () => {} });
      await probe.catch(() => drop(attempt));
      return link.state();
    },

    /** `task(client)` with at most `limits.ops` at once and the op deadline of a ready link (MS9). */
    run(task) {
      return limiter.run(async () => {
        const client = await link.client();
        const attempt = current;
        return withDeadline(task(client), { ms: limits.opDeadline, timers, onMiss: () => drop(attempt) });
      });
    },

    async stop() {
      stopped = true;
      if (retryTimer !== null) timers.clearTimeout(retryTimer);
      sweep?.cancel();
      sweep = null;
      settleWaiters((waiter) => waiter.reject(interrupted()));
      const child = current?.child;
      current = null;
      if (child) await stopChild(child, timers);
      await Promise.all(livePids.values());
    },
  };

  if (refusedRecord(machine, dataDir)) publish("unsupported");
  else if (!sshPath) publish("no-ssh");
  else startSweep(true);
  return link;
}
