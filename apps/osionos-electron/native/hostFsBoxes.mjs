// The native boxes the files frames can make main open (groot ADR 0099, LF29): the folder picker,
// "Allow edits" and the confirm before a file that tools run. One at a time for the whole app, only
// while its window has focus, and `limits.picks` per `limits.pickWindowMs` across every frame, so
// more frames never mean more boxes.
export function createBoxLimiter({ isFocused, now, limits }) {
  let opened = [];
  let open = false;
  /** `{ answer }` from `ask`, or `{ refused: true }` when no box may open now. */
  return async function inOneBox(ask) {
    const at = now();
    opened = opened.filter((time) => at - time < limits.pickWindowMs);
    if (!isFocused() || open || opened.length >= limits.picks) return { refused: true };
    open = true;
    opened.push(at);
    try {
      return { answer: await ask() };
    } finally {
      open = false;
    }
  };
}
