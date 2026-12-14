// A window's copy or cut, kept in main (groot ruling machines-writes MW21). The frame only ever names
// an entry when it copies; a paste names nothing but where to, so a page cannot forge what it pastes.
// The clip dies after its time on either clock, with its frame session, or with its root.

const TEN_MINUTES = 10 * 60_000;

/** One clip per window: the last copy or cut wins. */
export function createClipboard({ now = Date.now, monotonic = () => performance.now(), ttlMs = TEN_MINUTES } = {}) {
  let held = null;
  const fresh = () => {
    const wallAge = now() - held.wall;
    const monoAge = monotonic() - held.mono;
    // A wall clock set back reads as a negative age: that clip is not trusted either.
    return wallAge >= 0 && wallAge <= ttlMs && monoAge <= ttlMs;
  };
  return {
    set(clip) {
      held = { clip: Object.freeze({ ...clip }), wall: now(), mono: monotonic() };
    },
    /** The clip while it is fresh, or null; an expired one is dropped. */
    take() {
      if (held && !fresh()) held = null;
      return held?.clip ?? null;
    },
    drop() {
      held = null;
    },
    dropSession(session) {
      if (held?.clip.session === session) held = null;
    },
    dropRoot(rootId) {
      if (held?.clip.rootId === rootId) held = null;
    },
  };
}
