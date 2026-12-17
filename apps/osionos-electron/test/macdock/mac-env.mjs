// The Mac side of the S10 measurement drivers: the oracle, the pointer, the idle guard, a test
// program and the committed log (MD22). Runs ON THE MAC under ~/.asap-test/node, never in CI.
// Caveat: every timing here is two processes apart (driver and oracle, both on Date.now()); a
// process start of a few ms sits between an action stamp and the first trace line after it, so a
// measured delay over-reports by up to that start, never under-reports.
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { appendFileSync, mkdirSync } from "node:fs";
import { once } from "node:events";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { setTimeout as sleepMs } from "node:timers/promises";
import { parseTrace } from "./measure-kit.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
export const ORACLE = join(HERE, "oracle");
export const sleep = sleepMs;

export const run = (cmd, args, timeout = 20000) => execFileSync(cmd, args.map(String), { encoding: "utf8", timeout });
export const oracle = (...args) => run(ORACLE, args);

/** The pointer's "<event> <ms>" lines as { down, up, key, … } epoch ms. */
export function stamps(text) {
  const at = {};
  for (const line of text.split("\n")) {
    const [event, ms] = line.trim().split(" ");
    if (event && Number.isFinite(Number(ms))) at[event] = Number(ms);
  }
  return at;
}

/** "pid wid x y w h" lines of `oracle owner` as objects. */
export function windowsOf(appOrPid) {
  return oracle("owner", appOrPid).split("\n").filter(Boolean).map((l) => {
    const [pid, wid, x, y, w, h] = l.split(" ").map(Number);
    return { pid, wid, x, y, w, h };
  });
}

let caffeinate = null;
let posted = false;
/** The first pointer.js call flips the guard to lock-only (guard.sh says why). */
export const pointer = (...args) => {
  posted = true;
  return run("/usr/bin/osascript", ["-l", "JavaScript", join(HERE, "pointer.js"), ...args]);
};
/** The same without blocking, for an action taken while a drag is still running (MD27). */
export function pointerAsync(...args) {
  posted = true;
  const child = spawn("/usr/bin/osascript", ["-l", "JavaScript", join(HERE, "pointer.js"), ...args.map(String)], { stdio: ["ignore", "pipe", "inherit"] });
  let text = "";
  child.stdout.setEncoding("utf8");
  child.stdout.on("data", (chunk) => { text += chunk; });
  return once(child, "exit").then(([code]) => {
    if (code !== 0) throw new Error(`pointer.js ${args[0]} exited ${code}`);
    return text;
  });
}

/**
 * MD22: before every batch. Throws on a locked console, or, until this driver posted its own
 * first event, on an owner active in the last 120 s.
 */
export function guard() {
  const r = spawnSync("/bin/sh", [join(HERE, "guard.sh"), posted ? "locked" : "check"], { encoding: "utf8" });
  if (r.status !== 0) throw new Error(`guard refused the batch: ${(r.stdout || r.stderr).trim()}`);
  if (!caffeinate || caffeinate.exitCode !== null) {
    caffeinate = spawn("/usr/bin/caffeinate", ["-d", "-t", "600"], { stdio: "ignore" });
    caffeinate.unref();
  }
}
export function releaseGuard() {
  caffeinate?.kill();
  caffeinate = null;
}

/** A background oracle run (poll, cpu); stop() ends it and returns its stdout. */
export function record(mode, ...args) {
  const child = spawn(ORACLE, [mode, ...args.map(String)], { stdio: ["ignore", "pipe", "ignore"] });
  let text = "";
  child.stdout.setEncoding("utf8");
  child.stdout.on("data", (chunk) => { text += chunk; });
  return {
    async stop() {
      if (child.exitCode === null) {
        child.kill("SIGTERM");
        await once(child, "exit");
      }
      return text;
    },
  };
}
export async function trace(hostWid, progWid, body) {
  const poll = record("poll", hostWid, progWid);
  await sleep(150);
  let done = false;
  try {
    await body();
    await sleep(150);
    done = true;
  } finally {
    const text = await poll.stop();
    if (done) return parseTrace(text);
  }
  return null;
}

/** Polls fn() every 20 ms until it returns a truthy value or ms run out. */
export async function waitFor(fn, ms, what) {
  const end = Date.now() + ms;
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() > end) throw new Error(`timed out after ${ms} ms waiting for ${what}`);
    await sleep(20);
  }
}

export const pids = (pattern) => (spawnSync("/usr/bin/pgrep", ["-f", pattern], { encoding: "utf8" }).stdout || "")
  .split("\n").filter(Boolean).map(Number);
export const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };

/**
 * MD22: every verdict row goes to stdout and to results/<driver>.log with the date, so the
 * committed log is the console output. Returns the exit code the driver should end with.
 */
export function report(driver, rows) {
  mkdirSync(join(HERE, "results"), { recursive: true });
  const file = join(HERE, "results", `${driver}.log`);
  const head = `# ${new Date().toISOString()} ${driver} node ${process.version}`;
  const lines = [head, ...rows.map((r) => r.line)];
  for (const l of lines) console.log(l);
  appendFileSync(file, `${lines.join("\n")}\n`);
  return rows.every((r) => r.ok || r.skipped) && rows.some((r) => r.ok) ? 0 : 1;
}

/** --name value pairs from argv, with the required ones checked. */
export function options(argv, required) {
  const o = {};
  for (let i = 0; i < argv.length; i += 2) o[argv[i].replace(/^--/u, "")] = argv[i + 1];
  for (const k of required) if (o[k] === undefined) throw new Error(`missing --${k}`);
  return o;
}
