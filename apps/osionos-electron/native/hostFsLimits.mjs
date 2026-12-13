// The caps and the limiter every hostfs session shares (groot ADR 0098 LF19, LF21, LF28), apart
// from the sessions so each file stays under the 300-line rule.
// Caveat: every number here is a cap, not a measured need. inFlight 8 / queued 64 / nodeWide 2
// copy the Connector (fs-service); a page with more than 72 requests outstanding gets 429 and must
// retry. maxEvents 256: past it the queue collapses to one `overflow` and the page rescans every
// open folder, so a burst costs a full re-list instead of memory. idleMs 60 s: a session with no
// request and no pending poll for that long loses its watches, so a page frozen by the OS for a
// minute rescans on wake. picks 3 per 10 s for the whole app: a person choosing folders faster is
// told Interrupted. maxFrames 16: the tree plus fifteen panes showing a file at once; one more
// pane gets 429 and says so until another closes. perFrame 4: a frame that reconnects more than
// three times within idleMs waits for its old sessions to be swept (LF28).
export const SESSION_LIMITS = Object.freeze({
  maxSessions: 64, maxFrames: 16, perFrame: 4, idleMs: 60_000, inFlight: 8, queued: 64, maxEvents: 256, picks: 3, pickWindowMs: 10_000,
});

/** A refusal the HTTP gate answers with its status (403 or 429), never an op error. */
export class GateRefusal extends Error {
  constructor(status) {
    super(`refused with ${status}`);
    this.status = status;
  }
}

/** At most `size` tasks at once; the rest wait in arrival order. */
export function createLimiter(size) {
  let running = 0;
  const waiting = [];
  const next = () => {
    if (running >= size || !waiting.length) return;
    running += 1;
    waiting.shift()();
  };
  return {
    run(task) {
      return new Promise((resolve, reject) => {
        waiting.push(() => Promise.resolve().then(task).then(resolve, reject).finally(() => { running -= 1; next(); }));
        next();
      });
    },
  };
}
