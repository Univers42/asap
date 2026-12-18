// Which tabs are searching for their program's window, one search at a time across all tabs (devil
// ruling S9 PP4), so two programs started together are each told apart from a client list that
// already holds the other. A search either launches an entry and takes its one new window, or
// follows a held program whose window went while it runs to that process's next window. Only a
// launch that recorded its one process is searched (LP2); every other is a hand-off.

import { clientList, findNewWindow } from "./programWindow.mjs";

// Caveat: a recorded process that ends is noticed up to this late. Each check reads one
// /proc/<pid>/stat (LP12), plus one carrier scan once that process is gone.
const RUNNING_CHECK_MS = 250;

// Runs `check` RUNNING_CHECK_MS after the last one ended, so never two at once, on the timers'
// setTimeout alone; answers the function that ends it. A check that throws counts as "still
// running": the search then waits out its time.
function every(timers, check) {
  let id = null;
  let ended = false;
  const next = () => {
    id = timers.setTimeout(() => void check().catch(() => undefined).finally(() => { if (!ended) next(); }), RUNNING_CHECK_MS);
  };
  next();
  return () => { ended = true; timers.clearTimeout(id); };
}

export function createProgramFinder({ x11, ownPid, launch, windowMatch, isHeld, timers, findMs, owner }) {
  const searches = new Map();
  let queue = Promise.resolve();

  // Runs `work(job)` as the tab's search in the one queue; the tab searches until work settles. A
  // search that `follows` a held program stops when its recorded process ends (LP4), even while it
  // waits its turn.
  async function search(tabId, work, follows = null) {
    const job = { done: false, aborted: false, follows };
    searches.set(tabId, job);
    const unwatch = follows && every(timers, async () => {
      if (!(await owner.runs(follows.record)) && searches.get(tabId) === job) stop(tabId);
    });
    const turn = queue.then(() => work(job));
    queue = turn.catch(() => undefined);
    try {
      return await turn;
    } finally {
      if (unwatch) unwatch();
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

  // Answers { window, found } or { reason }; `found` (what the window is matched by, the client
  // list before the launch and the launch record) is what a search for the program's next window
  // needs. An entry whose match cannot be read is not launched: a declared class it would have
  // refused a window by is never dropped.
  async function launched(atoms, appId, job) {
    let match;
    try { match = await windowMatch(appId); } catch { return { reason: "launch_failed" }; }
    if (job.aborted) return { reason: "closed" };
    const before = new Set(await clientList(x11, atoms));
    const started = await launch(appId);
    if (!started?.ok) return { reason: started?.reason ?? "launch_failed" };
    const { record } = started;
    if (!record) return { reason: "handoff" };
    if (job.aborted) return { reason: "closed" };
    // LP12: once the recorded process is gone, one carrier scan decides. With no process carrying
    // its token left, no window can come and the search ends now; otherwise it waits out findMs.
    const unwatch = every(timers, async () => {
      if (job.done || (await owner.runs(record))) return;
      unwatch();
      if (await owner.carrierAlive(record)) return;
      job.ended = true;
      job.stop?.();
    });
    const window = await findNewWindow({ x11, atoms, before, rules: { match, ownPid, isHeld, record, owner }, job, timers, deadlineMs: findMs })
      .finally(unwatch);
    if (job.aborted) return { reason: "closed" };
    if (window) return { window, found: { match, before, record } };
    // LP8: a terminal that ended while another's window opened handed its command to one already
    // running; "close it and open it again" cannot work while that one runs, so it is a hand-off.
    if (job.ended && job.sawOutside) return { reason: match?.terminal ? "handoff" : "opened_outside" };
    if (job.ended) return { reason: "ended_without_window" };
    return { reason: job.sawOwn || job.sawOutside ? "opened_outside" : "no_new_window" };
  }

  // The next window its match lets the held program's recorded process hold, or null when none
  // comes within findMs, or the search is stopped.
  async function nextWindow(atoms, { match, before, record }, job) {
    const window = job.aborted ? null : await findNewWindow({ x11, atoms, before, rules: { match, ownPid, isHeld, record, owner }, job, timers, deadlineMs: findMs });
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
