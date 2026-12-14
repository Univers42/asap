// A machine folder's delete (groot ruling machines-writes MW6, MW12, MW15; WRITES-CONTRACT delete).
// A delete there is permanent, so the tree is walked before the box (git, too-large, a folder others
// can write into), and after the box every entry is LSTATed again and must still be the one the box
// counted before it goes. Entries go deepest first; a link is REMOVEd as a link (F7) and what it
// leads to is never listed. Each step runs inside one link run and stops at its own budget.
import { posix } from "node:path";
import { fsFail } from "./.generated/hostfs/fs-errors.mjs";
import { checkChain, checkNames, inspectOrNull } from "./remoteLanding.mjs";
import { sourceOf } from "./remoteMoves.mjs";
import { isPrivateDir, refused } from "./remoteTrust.mjs";
import { STEP_MS, createWalk } from "./remoteWalk.mjs";

// Caveat: 32 changes in flight, as the walk's LSTATs; correct at any width, only slower or faster.
const IN_FLIGHT = 32;

/** The entry to delete, before the box: a folder needs `recursive` (contract: IsADirectory). */
export async function planDelete(machine, { rel, recursive }) {
  checkNames(rel);
  const source = await sourceOf(machine, rel);
  if (source.node.kind === "dir" && recursive !== true) throw fsFail("IsADirectory");
  return { path: source.path, node: source.node, uid: machine.uid };
}

/** The walk a delete runs before its box; a folder failing MW6 inside the tree is refused. */
export function walkOfDelete(plan, options = {}) {
  const checkDir = (_path, node) => {
    if (!isPrivateDir(node, plan.uid)) throw refused("PermissionDenied", "shared-path");
  };
  return createWalk(plan.path, { ...options, checkDir });
}

// Caveat: a folder's size and mtime change as its own entries go, so a folder is matched on its
// kind and mode only; anything added to it after the walk still stops its RMDIR (not empty).
function sameEntry(was, now) {
  if (!now || now.kind !== was.kind || now.mode !== was.mode) return false;
  if (was.kind === "dir") return true;
  return now.size === was.size && Math.floor(now.mtimeMs / 1000) === Math.floor(was.mtimeMs / 1000);
}

// STATUS 4 says nothing on its own (F6): an entry still there after a failed RMDIR is a folder that
// gained an entry the box never counted; one gone meanwhile was changed by someone else too.
async function removed(client, { path, node }) {
  try {
    await (node.kind === "dir" ? client.rmdir(path) : client.remove(path));
  } catch (error) {
    if (!(await inspectOrNull(client, path)) || node.kind === "dir") throw fsFail("Conflict");
    throw fsFail(error);
  }
}

// The deepest entries first, in groups of one depth, so no group holds a folder and what is in it.
function groupsOf(entries) {
  const order = [...entries].reverse();
  const groups = [];
  for (const entry of order) {
    const last = groups.at(-1);
    if (last && last[0].depth === entry.depth && last.length < IN_FLIGHT) last.push(entry);
    else groups.push([entry]);
  }
  return groups;
}

/**
 * The delete after the box, over `walk`'s entries; `removed`/`total` say how far it went when it stops.
 * Caveat: an entry's LSTAT and its REMOVE are two requests; a swap between them is removed as found,
 * bounded by MW6 (only us or root can change a checked folder).
 */
export function createDeletion(plan, walk, { now = Date.now } = {}) {
  if (!walk.done()) throw new Error("a delete runs over a finished walk");
  const groups = groupsOf(walk.entries);
  const state = { removed: 0, total: walk.entries.length, stopped: false, next: 0 };

  async function group(machine, entries) {
    const found = await Promise.all(entries.map((entry) => inspectOrNull(machine.client, entry.path)));
    const changed = found.findIndex((node, at) => !sameEntry(entries[at].node, node));
    const unnamed = entries.findIndex((entry) => entry.skipped);
    const until = [changed, unnamed].filter((at) => at >= 0).reduce((a, b) => Math.min(a, b), entries.length);
    await Promise.all(entries.slice(0, until).map((entry) => removed(machine.client, entry)));
    state.removed += until;
    if (until === changed) throw fsFail("Conflict");
    if (until < entries.length) throw refused("Unsupported", "name");
  }

  /** Deletes until done or `budgetMs` passed; resolves whether the delete is complete. */
  async function step(machine, budgetMs = STEP_MS) {
    if (state.stopped) throw fsFail("Interrupted");
    const until = now() + budgetMs;
    await checkChain(machine, posix.dirname(plan.path));
    while (state.next < groups.length) {
      if (now() > until) return false;
      await group(machine, groups[state.next]);
      state.next += 1;
    }
    return true;
  }

  return {
    step,
    stop: () => { state.stopped = true; },
    get removed() { return state.removed; },
    get total() { return state.total; },
  };
}
