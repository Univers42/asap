// The bounded walk a machine move, rename or delete runs over a folder before it changes anything
// (groot ruling machines-writes MW15; WRITES-CONTRACT `too-large`, `git`). Every entry is LSTATed and
// only an LSTAT "dir" is listed, so the walk never goes through a link. A walk is resumable: each
// step() runs inside one link run and stops at its own budget, so a tree that takes longer than the
// link's 10 s op deadline is walked over several runs instead of dropping the link.
import { fsFail } from "./.generated/hostfs/fs-errors.mjs";
import { refused } from "./remoteTrust.mjs";

// Caveat: 5 000 entries, depth 32 and 60 s are the ruling's caps, not measurements; a larger tree
// is refused as too-large and has to be handled from a shell on that machine.
export const WALK_LIMITS = Object.freeze({ entries: 5000, depth: 32, ms: 60_000 });
// Caveat: 4 s of link time per step leaves room under the 10 s op deadline for one slow listing;
// a single listing slower than 6 s more still misses it and answers Interrupted.
export const STEP_MS = 4000;
// Caveat: 32 LSTATs in flight is a guess at what a server answers without queueing; the walk is
// correct at any width, only slower or faster.
const IN_FLIGHT = 32;

const tooLarge = () => refused("TooLarge", "too-large");
const isGit = (name) => name.toLowerCase() === ".git";

async function inspected(client, path) {
  try { return await client.inspect(path); } catch (error) { throw fsFail(error); }
}

async function listed(client, path) {
  try { return await client.list(path); } catch (error) { throw fsFail(error); }
}

/** A walk of `top` (an absolute server path); `checkDir(path, node)` refuses a folder by throwing. */
export function createWalk(top, { limits = WALK_LIMITS, checkDir = () => {}, now = Date.now } = {}) {
  const entries = [];
  const counts = { files: 0, folders: 0, skipped: 0 };
  let next = 0;
  let started = null;

  function keep(path, node, depth) {
    if (entries.length >= limits.entries) throw tooLarge();
    entries.push({ path, node, depth });
    if (depth > 0 && node.kind === "dir") counts.folders += 1;
    else if (depth > 0) counts.files += 1;
  }

  async function children(client, at) {
    const { path, node, depth } = at;
    checkDir(path, node);
    const listing = await listed(client, path);
    if (listing.truncated) throw tooLarge();
    if (listing.entries.some((entry) => isGit(entry.name))) throw refused("PermissionDenied", "git");
    counts.skipped += listing.skipped;
    // Kept on the folder too: a delete must leave a folder whose entries it cannot name (MW12).
    if (listing.skipped) at.skipped = listing.skipped;
    if (listing.entries.length && depth + 1 > limits.depth) throw tooLarge();
    if (entries.length + listing.entries.length + listing.skipped > limits.entries) throw tooLarge();
    for (let at = 0; at < listing.entries.length; at += IN_FLIGHT) {
      const batch = listing.entries.slice(at, at + IN_FLIGHT).map((entry) => `${path === "/" ? "" : path}/${entry.name}`);
      const nodes = await Promise.all(batch.map((child) => inspected(client, child)));
      batch.forEach((child, index) => keep(child, nodes[index], depth + 1));
    }
  }

  /** Walks until done or `budgetMs` passed; resolves whether the walk is complete. */
  async function step(client, budgetMs = STEP_MS) {
    started ??= now();
    const until = now() + budgetMs;
    if (entries.length === 0) keep(top, await inspected(client, top), 0);
    while (next < entries.length) {
      if (now() - started > limits.ms) throw tooLarge();
      if (now() > until) return false;
      const at = entries[next];
      next += 1;
      if (at.node.kind === "dir") await children(client, at);
    }
    return true;
  }

  // Entries are kept breadth first, so every folder comes before what it holds.
  return { step, entries, counts, done: () => entries.length > 0 && next === entries.length };
}
