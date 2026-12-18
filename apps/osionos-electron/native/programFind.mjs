// Which tabs are searching for their program's window, one search at a time across all tabs (devil
// ruling S9 PP4), so two programs started together are each told apart from a client list that
// already holds the other. A search either launches an entry and takes its one new window, or
// follows a held program whose window went while it runs to that process's next window.

import { clientList, findNewWindow } from "./programWindow.mjs";

const RUNNING_CHECK_MS = 250;

export function createProgramFinder({ x11, ownPid, launch, windowClass, isHeld, timers, findMs, pidAlive }) {
  const searches = new Map();
  let queue = Promise.resolve();

  // Runs `work(job)` as the tab's search in the one queue; the tab searches until work settles. A
  // search that `follows` a held program stops when that process ends, even while it waits its turn.
  async function search(tabId, work, follows = null) {
    const job = { done: false, aborted: false, follows };
    searches.set(tabId, job);
    const running = follows && timers.setInterval(() => { if (!pidAlive(follows.pid)) stop(tabId); }, RUNNING_CHECK_MS);
    const turn = queue.then(() => work(job));
    queue = turn.catch(() => undefined);
    try {
      return await turn;
    } finally {
      if (running) timers.clearInterval(running);
      searches.delete(tabId);
    }
  }

  function stop(tabId) {
    const job = searches.get(tabId);
    if (!job) return false;
    job.aborted = true;
    job.stop?.();
    return true;
  }

  // Answers { window, found } or { reason }; `found` (the class and the client list before the
  // launch) is what a search for the program's next window needs.
  async function launched(atoms, appId, job) {
    const cls = await windowClass(appId).catch(() => null);
    if (job.aborted) return { reason: "closed" };
    // PP4: a program whose entry names no window class is never held; it starts on the desktop.
    if (!cls) {
      const started = await launch(appId);
      return { reason: started?.ok ? "no_class" : started?.reason ?? "launch_failed" };
    }
    const before = new Set(await clientList(x11, atoms));
    const started = await launch(appId);
    if (!started?.ok) return { reason: started?.reason ?? "launch_failed" };
    const window = job.aborted ? null : await findNewWindow({ x11, atoms, before, rules: { cls, ownPid, isHeld }, job, timers, deadlineMs: findMs });
    if (job.aborted) return { reason: "closed" };
    if (!window) return { reason: job.sawNew ? "opened_outside" : "no_new_window" };
    return { window, found: { cls, before } };
  }

  // The next window of the held program's class from its process, or null when none comes within
  // findMs, or the search is stopped.
  async function nextWindow(atoms, { cls, before, pid }, job) {
    const window = job.aborted ? null : await findNewWindow({ x11, atoms, before, rules: { cls, ownPid, isHeld, fromPid: pid }, job, timers, deadlineMs: findMs });
    return job.aborted ? null : window;
  }

  return {
    search, stop, launched, nextWindow,
    has: (tabId) => searches.has(tabId),
    count: () => searches.size,
    follows: (tabId) => searches.get(tabId)?.follows,
    stopAll: () => { for (const tabId of searches.keys()) stop(tabId); },
  };
}
