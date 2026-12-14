// What a folder holds before a structural op takes all of it (ruling 2026-12-13 disk file tabs,
// LF58, used by a folder move under LF66): read with lstat-typed entries only, so a link is one
// entry and never a way into somewhere else; within 10 000 entries and 2 s.
// Caveat: the budget is the ruling's, not a measurement, so a clean folder past 10 000 entries or
// on a disk slower than 2 s is refused (over-refusal, the safe direction). It under-reports in two
// ways: what a link points at is never looked at (a link to a `.git` moves as a link, its target
// stays), and the tree can change between the walk and the op (same-user program only, LF53).
import { opendir } from "node:fs/promises";
import path from "node:path";

const GIT = ".git";
export const isPage = (name) => /\.omd$/i.test(name);

/**
 * `{refused, entries}`: refused is null, "git" (a `.git` anywhere, any case), "page" (a `.omd`,
 * only with `pages`), "budget" (past maxEntries or maxMs) or "unreadable" (a folder it cannot list).
 */
export async function walkFolder(dir, { pages = false, maxEntries = 10_000, maxMs = 2_000, now = performance.now.bind(performance) } = {}) {
  const started = now();
  const folders = [dir];
  let entries = 0;
  while (folders.length) {
    const folder = folders.pop();
    // opendir streams the listing, so one huge folder is refused at the budget, not read whole;
    // leaving the loop early closes the handle.
    try {
      for await (const entry of await opendir(folder)) {
        entries += 1;
        if (entries > maxEntries || now() - started > maxMs) return { refused: "budget", entries };
        if (entry.name.toLowerCase() === GIT) return { refused: "git", entries };
        if (pages && isPage(entry.name)) return { refused: "page", entries };
        if (entry.isDirectory()) folders.push(path.join(folder, entry.name));
      }
    } catch {
      return { refused: "unreadable", entries };
    }
  }
  return { refused: null, entries };
}
