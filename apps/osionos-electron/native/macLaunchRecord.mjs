// QC5 on macOS: which process a launch made. `open -a` hands the start to LaunchServices and says
// nothing of the pid, so the process list is read before and after: only a bundle that was not
// running before and has exactly one new process after is recorded (pid + start time). Any other
// launch is a handoff — never docked and never asked to close. Records live in memory (QC9).
// Caveat: matching is by the bundle's Contents/MacOS/ prefix of ps `comm`; a helper process the
// program starts from the same folder within the read window makes two, so the launch is a
// handoff (under-docking, never a wrong pid). A process outside that folder is not seen.

import { execFile } from "node:child_process";
import path from "node:path";

const PS_TIMEOUT_MS = 2000;
// Caveat: `open -a` usually returns after the process exists; the re-reads cover a slow start.
// A program that appears after the last read is a handoff, not a record.
export const READ_AFTER_MS = Object.freeze([0, 150, 400]);

const LINE = /^\s*(\d+)\s+(\w{3}\s+\w{3}\s+\d{1,2}\s+\d{2}:\d{2}:\d{2}\s+\d{4})\s+(.+)$/;

/** Rows of `ps -axo pid=,lstart=,comm=`; a line that does not parse is skipped. */
export function parsePs(text) {
  const rows = [];
  for (const line of String(text).split("\n")) {
    const m = LINE.exec(line);
    if (m) rows.push({ pid: Number(m[1]), start: m[2].replace(/\s+/g, " "), comm: m[3].trim() });
  }
  return rows;
}

// A bundle path is POSIX on macOS, the only platform this runs on; tests run it on Windows too.
export const executableDir = (bundlePath) => path.posix.join(bundlePath, "Contents", "MacOS") + "/";

const inBundle = (rows, dir) => rows.filter((row) => row.comm.startsWith(dir));

export function readPsDefault() {
  return new Promise((resolve) => {
    execFile("/bin/ps", ["-axo", "pid=,lstart=,comm="], { timeout: PS_TIMEOUT_MS, env: { LC_ALL: "C" } }, (error, out) => {
      resolve(error ? null : parsePs(out));
    });
  });
}

/**
 * deps: { readPs() → rows|null, wait(ms), readAfter? }
 * launch(id, bundlePath, start) runs start() (the existing `open -a`) and answers its result plus
 * `record` ({id, pid, start}) or `handoff` (a reason).
 */
export function createLaunchRecords({ readPs = readPsDefault, wait, readAfter = READ_AFTER_MS }) {
  const records = new Map();

  async function newProcess(dir, before) {
    const known = new Set(before.map((row) => row.pid));
    let elapsed = 0;
    for (const at of readAfter) {
      if (at > elapsed) { await wait(at - elapsed); elapsed = at; }
      const rows = await readPs();
      if (!rows) return { handoff: "ps_failed" };
      const fresh = inBundle(rows, dir).filter((row) => !known.has(row.pid));
      if (fresh.length > 1) return { handoff: "many_processes" };
      if (fresh.length === 1) return { row: fresh[0] };
    }
    return { handoff: "no_new_process" };
  }

  async function launch(id, bundlePath, start) {
    const dir = executableDir(bundlePath);
    const before = await readPs();
    if (!before) return { ...(await start()), handoff: "ps_failed" };
    if (inBundle(before, dir).length > 0) return { ...(await start()), handoff: "already_running" };
    const result = await start();
    if (!result.ok) return result;
    const found = await newProcess(dir, before);
    if (found.handoff) return { ...result, handoff: found.handoff };
    const record = Object.freeze({ id, pid: found.row.pid, start: found.row.start });
    records.set(id, record);
    return { ...result, record };
  }

  /** The record when its pid still runs with the same start time; a dead record is dropped. */
  async function live(id) {
    const record = records.get(id);
    if (!record) return null;
    const rows = await readPs();
    if (!rows) return null;
    if (rows.some((row) => row.pid === record.pid && row.start === record.start)) return record;
    records.delete(id);
    return null;
  }

  return { launch, live, forget: (id) => records.delete(id), size: () => records.size };
}
