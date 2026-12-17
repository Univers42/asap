// Main's end of the macOS docking helper (devil ruling S10 MD3, MD25): one long-lived osascript
// process, spawned by the first request and ended by close() on the last undock. Every request
// carries an id; one answer per id. An exit main did not ask for, stdout EOF, a spawn error or a
// missing answer all end the process the same way, once: every request in flight is rejected,
// nothing is replayed, and onDeath(reason) tells the backend. The backend decides with
// afterDeath() whether a respawn is allowed.

import { encode, parseReply } from "./macDockProtocol.mjs";

const OSASCRIPT = "/usr/bin/osascript";
// Caveat: a helper slower than this to answer one command (a machine under heavy load, a
// first AX call that waits on the trust daemon) is taken for dead; the cost is one undock.
export const ANSWER_MS = 1000;
// Caveat: the helper ends on stdin EOF; one stuck in an AX call past this is killed, which can
// leave a program mid-move. MD3 asks for an exit within 1 s of the last undock.
export const CLOSE_KILL_MS = 900;
const MIN_TO_NEXT_RESPAWN_MS = 10 * 60 * 1000;
const EARLY_DEATH_MS = 5000;
const MAX_RESPAWNS = 2;

// MD25 revival cap. `respawns` is this app session's list of respawn times.
export function afterDeath(now, respawns) {
  const last = respawns.length ? respawns[respawns.length - 1] : null;
  if (last !== null && now - last < EARLY_DEATH_MS) return "off";
  if (respawns.length >= MAX_RESPAWNS) return "off";
  if (last !== null && now - last < MIN_TO_NEXT_RESPAWN_MS) return "off";
  return "respawn";
}

export function createMacDockClient({ spawn, helperPath, onDeath, timers = globalThis, answerMs = ANSWER_MS, closeKillMs = CLOSE_KILL_MS }) {
  let child = null;
  let state = "idle";
  let nextId = 1;
  let buffered = "";
  const pending = new Map();

  function settleAll(reason) {
    for (const { reject, timer } of pending.values()) {
      timers.clearTimeout(timer);
      reject(new Error(reason));
    }
    pending.clear();
  }

  function die(reason) {
    if (state !== "running") return;
    state = "dead";
    const dying = child;
    child = null;
    settleAll(reason);
    try { dying.kill("SIGKILL"); } catch { /* already gone */ }
    onDeath(reason);
  }

  function readLines(chunk) {
    buffered += chunk;
    let cut = buffered.indexOf("\n");
    while (cut >= 0) {
      const reply = parseReply(buffered.slice(0, cut));
      buffered = buffered.slice(cut + 1);
      const waiting = reply && pending.get(reply.id);
      if (waiting) {
        pending.delete(reply.id);
        timers.clearTimeout(waiting.timer);
        waiting.resolve(reply);
      }
      cut = buffered.indexOf("\n");
    }
  }

  function start() {
    buffered = "";
    const proc = spawn(OSASCRIPT, ["-l", "JavaScript", helperPath], { stdio: ["pipe", "pipe", "ignore"] });
    child = proc;
    state = "running";
    const mine = (fn) => (...a) => { if (child === proc) fn(...a); };
    proc.on("error", mine(() => die("spawn_error")));
    proc.on("exit", mine((code, signal) => die(`exit:${signal || code}`)));
    proc.stdout.setEncoding("utf8");
    proc.stdout.on("data", mine(readLines));
    proc.stdout.on("end", mine(() => die("eof")));
    proc.stdin.on("error", mine(() => die("stdin_error")));
  }

  function request(command, args = []) {
    if (state === "dead") return Promise.reject(new Error("dead"));
    const id = nextId++;
    let line;
    try { line = encode(id, command, args); } catch (error) { return Promise.reject(error); }
    if (state === "idle") start();
    return new Promise((resolve, reject) => {
      const timer = timers.setTimeout(() => die("no_answer"), answerMs);
      pending.set(id, { resolve, reject, timer });
      child.stdin.write(line);
    });
  }

  // The last undock or gate-off: ask the helper to end, and kill it if it does not.
  function close() {
    if (state !== "running") return;
    const ending = child;
    child = null;
    state = "idle";
    settleAll("closed");
    const kill = timers.setTimeout(() => { try { ending.kill("SIGKILL"); } catch { /* gone */ } }, closeKillMs);
    ending.on("exit", () => timers.clearTimeout(kill));
    try { ending.stdin.end(); } catch { /* the kill above ends it */ }
  }

  // After afterDeath() said "respawn": the next request spawns a fresh helper.
  function revive() {
    if (state === "dead") state = "idle";
  }

  return { request, close, revive, state: () => state };
}
