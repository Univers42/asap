// Says when a workspace folder is open on another computer too (groot ADR 0092 F15): a folder
// synced between two machines and edited on both at once loses one side's edits to the sync
// client's conflict copies. Each open folder carries LOCK_FILE, rewritten every HEARTBEAT_MS
// and removed on quit; a fresh lock written by another host is reported, never obeyed.
// Caveat: a warning, not mutual exclusion. A sync client delivers the other machine's lock late
// (seconds to minutes), so two machines opening the folder within that delay both see it free
// until the next heartbeat crosses over; a machine asleep or crashed for over STALE_MS reads
// as gone. Host names are compared as given: two machines with the same name never warn. A sync
// client's conflict copies of LOCK_FILE are left alone; nothing reads them.
import { readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { writePage } from "./workspaceFs.mjs";

export const LOCK_FILE = ".asap-open.json";
export const HEARTBEAT_MS = 60_000;
export const STALE_MS = 3 * HEARTBEAT_MS;

function readLock(file) {
  try { return JSON.parse(readFileSync(file, "utf8")); } catch { return null; }
}

/** Claims `dir` for this host; `check()` rewrites the claim and says who else holds it, if anyone. */
export function claimFolder(dir, { host, pid, now = Date.now }) {
  const file = join(dir, LOCK_FILE);
  function check() {
    const held = readLock(file);
    const at = Date.parse(held?.at);
    const elsewhere = held && held.host !== host && now() - at < STALE_MS ? { host: String(held.host), since: held.at } : null;
    writePage(file, `${JSON.stringify({ host, pid, at: new Date(now()).toISOString() })}\n`);
    return elsewhere;
  }
  return {
    check,
    release() {
      const held = readLock(file);
      if (held?.host === host && held?.pid === pid) rmSync(file, { force: true });
    },
  };
}

/**
 * Keeps every folder `folders()` names claimed: claims now and every HEARTBEAT_MS (a folder made
 * since is picked up on the next beat), and calls onElsewhere({dir, host, since}) once per other
 * host seen in a folder. Returns stop(), which also removes this host's locks.
 */
export function guardFolders({ folders, host, pid, onElsewhere, now = Date.now, every = HEARTBEAT_MS }) {
  const claims = new Map();
  const told = new Set();
  function beat() {
    for (const dir of folders()) {
      if (!claims.has(dir)) claims.set(dir, claimFolder(dir, { host, pid, now }));
      let other = null;
      try { other = claims.get(dir).check(); } catch (e) { console.error(`[files] folder lock not written in ${dir}:`, e.message); }
      if (other && !told.has(`${dir}\n${other.host}`)) { told.add(`${dir}\n${other.host}`); onElsewhere({ dir, ...other }); }
    }
  }
  beat();
  const timer = setInterval(beat, every);
  timer.unref?.();
  return function stop() {
    clearInterval(timer);
    for (const claim of claims.values()) { try { claim.release(); } catch { /* the folder may be gone; a stale lock expires */ } }
    claims.clear();
  };
}
