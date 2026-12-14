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
// Caveat: a route that answered with another key is skipped for 10 min (MS33). One that becomes
// the machine again inside that window (an address handed back by DHCP) stays unused until a
// resume, a network change or connect(); the skip only spares the impostor our dials.
// Caveat: a second hung op within 60 s of the sweep the first one caused backs off (MS41), so a
// link that is slow but not dead waits 1 s or more before its next session.
// Caveat: stop() gives up after 5 s (MS40). A child that survives SIGKILL (stuck in the kernel)
// stays in the pid file, and the next launch's reaper is the one that deals with it.
export const LINK_LIMITS = Object.freeze({
  wait: 5000, opDeadline: 10000, pingDeadline: 3000, connectEvery: 10000,
  backoffFirst: 1000, backoffMax: 30000, ops: 2,
  mismatchSkip: 600000, missWindow: 60000, stopBound: 5000,
});

// States no retry can change: no ssh binary, a data folder or record ssh cannot be given safely
// (MS6, MS39). `needs-key` and `no-sftp` wait for connect(), never for time or a resume (MS38):
// each retry is a failed login in the server's log, and fail2ban's default jail bans after 5.
const TERMINAL = new Set(["no-ssh", "unsupported"]);
// key-changed is retried like offline (MS32): no route verified, but one may yet.
const RETRIED = new Set(["offline", "key-changed"]);
const SYSTEM_TIMERS = { now: () => Date.now(), setTimeout: (fn, ms) => setTimeout(fn, ms), clearTimeout: (id) => clearTimeout(id) };
const interrupted = () => fsFail("Interrupted");

export function refusedRecord(machine, dataDir) {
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
  // pid → its end, so stop() returns only after the last pid-file write (MS10).
  const livePids = new Map();
  // route id → when its mismatch skip ends (MS33).
  const skipped = new Map();
  const limiter = createLimiter(limits.ops);
  let status = { state: "connecting", route: null };
  let current = null;
  let sweep = null;
  let retryTimer = null;
  let failures = 0;
  let lastReset = -Infinity;
  let lastMissSweep = -Infinity;
  let stopping = null;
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
  // The first of exit and close: a grandchild holding stderr delays close forever (MS40).
  const track = (child) => {
    if (!child?.pid) return;
    const ended = new Promise((resolve) => { child.once("exit", resolve); child.once("close", resolve); });
    livePids.set(child.pid, ended.then(() => { livePids.delete(child.pid); writePids(); }));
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
    if (RETRIED.has(state) && !stopped) scheduleRetry();
  };
  const liveSkips = () => [...skipped].filter(([, until]) => until > timers.now()).map(([id]) => id);
  const skip = (routes) => { for (const route of routes) skipped.set(route.id, timers.now() + limits.mismatchSkip); };
  const adopt = ({ attempt, route }) => {
    if (attempt.lost) { sweepFailed("offline"); return; }
    current = attempt;
    current.readyAt = timers.now();
    failures = 0;
    publish("ready", route.name);
    settleWaiters((waiter) => waiter.resolve(attempt.client));
  };

  // A route still skipped as another machine keeps the link key-changed rather than offline: it
  // is the only thing known about the machine that offline would hide (MS32).
  function startSweep(visible) {
    if (stopped || sweep) return;
    const skips = liveSkips();
    const routes = machine.ssh.routes.filter((route) => !skips.includes(route.id));
    if (skips.length && !routes.length) { sweepFailed("key-changed"); return; }
    let pins;
    try { pins = writeKnownHosts(dataDir, machine); } catch { sweepFailed("offline"); return; }
    if (visible) publish("connecting");
    const run = sweepRoutes({ routes, attempt: (route) => dial(route, pins), timers });
    sweep = run;
    run.done.then((result) => {
      if (sweep !== run) return;
      sweep = null;
      skip(result.mismatched);
      if (result.attempt) adopt(result);
      else sweepFailed(result.state === "offline" && liveSkips().length ? "key-changed" : result.state);
    });
  }
  const sweepNow = () => {
    failures = 0;
    if (retryTimer !== null) { timers.clearTimeout(retryTimer); retryTimer = null; }
    startSweep(true);
  };

  // One the server dropped within 10 s of ready backs off, so a server that accepts and hangs up
  // cannot spin the sweep.
  function lost(handle) {
    handle.lost = true;
    if (handle !== current) return;
    current = null;
    if (timers.now() - handle.readyAt >= limits.connectEvery) startSweep(true);
    else sweepFailed("offline");
  }
  // A child we kill for a missed deadline sweeps at once (ruling A5), unless the sweep the last
  // miss caused is under 60 s old (MS41). It is detached before it dies, so an op queued behind
  // the miss waits for the new route instead of the dying session.
  const drop = (attempt) => {
    if (!attempt || attempt !== current) return;
    current = null;
    attempt.kill();
    if (timers.now() - lastMissSweep < limits.missWindow) { sweepFailed("offline"); return; }
    lastMissSweep = timers.now();
    startSweep(true);
  };
  const notes = () => machine.ssh.routes
    .filter((route) => liveSkips().includes(route.id))
    .map((route) => ({ route: route.name, note: "not-this-machine" }));

  const link = {
    /** `notes` names the routes skipped as another machine (MS35), and is absent when none are. */
    state() {
      const routeNotes = status.state === "unsupported" ? [] : notes();
      return routeNotes.length ? { ...status, notes: routeNotes } : { ...status };
    },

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

    /**
     * Retry now with every route, at most once per `limits.connectEvery` (MS16); a no-op while a
     * sweep runs (MS37).
     */
    connect() {
      if (stopped || TERMINAL.has(status.state) || status.state === "ready" || sweep) return;
      if (timers.now() - lastReset < limits.connectEvery) return;
      lastReset = timers.now();
      skipped.clear();
      sweepNow();
    },

    /**
     * After a resume or a network change (MS13, MS33): prove the session, or sweep every route
     * again when the link is offline or key-changed. A refused login is left to connect() (MS38).
     */
    async ping() {
      const attempt = current;
      skipped.clear();
      if (status.state !== "ready" || !attempt) {
        if (!stopped && RETRIED.has(status.state) && !sweep) sweepNow();
        return link.state();
      }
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

    /**
     * `task(client, { step, now })` for a read longer than one op (ADR 0113 BF13-cap5): it holds one
     * limiter slot, and each request it wraps in `step` gets the op deadline, a miss dropping the link.
     */
    runLong(task) {
      return limiter.run(async () => {
        const client = await link.client();
        const attempt = current;
        const step = (work) => withDeadline(work, { ms: limits.opDeadline, timers, onMiss: () => drop(attempt) });
        return task(client, { step, now: timers.now });
      });
    },

    /** Ends every child; settles within `limits.stopBound` ms, and the same promise every call. */
    stop() {
      stopping ??= stopAll();
      return stopping;
    },
  };

  function stopAll() {
    stopped = true;
    if (retryTimer !== null) timers.clearTimeout(retryTimer);
    sweep?.cancel();
    sweep = null;
    settleWaiters((waiter) => waiter.reject(interrupted()));
    const child = current?.child;
    current = null;
    const ended = (child ? stopChild(child, timers) : Promise.resolve()).then(() => Promise.all(livePids.values()));
    let bound;
    const giveUp = new Promise((resolve) => { bound = timers.setTimeout(resolve, limits.stopBound); });
    return Promise.race([ended, giveUp]).then(() => timers.clearTimeout(bound));
  }

  if (refusedRecord(machine, dataDir)) publish("unsupported");
  else if (!sshPath) publish("no-ssh");
  else startSweep(true);
  return link;
}
