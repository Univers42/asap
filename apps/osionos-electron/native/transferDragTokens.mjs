// The drags in flight between frames, kept in main (groot ruling machines-writes Amendment 3, MW69).
// The source frame names what it drags here and puts only a random nonce on the drag; the target's
// drop hands that nonce back, so no page can say what a drop moves. A token counts once, lives 30 s
// on both clocks, and dies with its session or its root. A drop may reach main before its dragBegin
// does (two frames, two connections), so a redeem waits a short while for an unknown nonce (MW70).

const NONCE = /^[0-9a-f]{32}$/;
const THIRTY_SECONDS = 30_000;
const LIVE_MAX = 8;
// Caveat: only the last SPENT_KEPT spent nonces are remembered; an older one could be begun again.
// That is a fresh drag the source frame starts itself, never a replay of what was moved.
const SPENT_KEPT = 256;

export function createDragTokens({ now = Date.now, monotonic = () => performance.now(), ttlMs = THIRTY_SECONDS, max = LIVE_MAX, lateMs = 2_000 } = {}) {
  const live = new Map();
  const spent = new Set();
  const waiting = new Map();

  const fresh = (held) => {
    const wallAge = now() - held.wall;
    // A wall clock set back reads as a negative age: that token is not trusted either.
    return wallAge >= 0 && wallAge <= ttlMs && monotonic() - held.mono <= ttlMs;
  };
  const spend = (nonce) => {
    live.delete(nonce);
    spent.add(nonce);
    if (spent.size > SPENT_KEPT) spent.delete(spent.values().next().value);
    const wake = waiting.get(nonce);
    if (wake) wake();
  };
  const prune = () => {
    for (const [nonce, held] of live) if (!fresh(held)) spend(nonce);
  };
  const take = (nonce) => {
    const held = live.get(nonce);
    if (!held) return null;
    spend(nonce);
    return fresh(held) ? held.record : null;
  };

  return {
    /** Holds what a frame drags under its nonce; false for a bad, known or one-too-many nonce. */
    begin(nonce, record) {
      if (typeof nonce !== "string" || !NONCE.test(nonce) || live.has(nonce) || spent.has(nonce)) return false;
      prune();
      if (live.size >= max) return false;
      live.set(nonce, { record: Object.freeze({ ...record }), wall: now(), mono: monotonic() });
      const wake = waiting.get(nonce);
      if (wake) wake();
      return true;
    },
    /**
     * MW72/MW74: the source's own session ends its drag; a token already redeemed is past revoking.
     * A revoke that overtakes its dragBegin (two requests, no order between them) spends the nonce.
     */
    revoke(nonce, session) {
      if (typeof nonce !== "string" || !NONCE.test(nonce) || spent.has(nonce)) return;
      const held = live.get(nonce);
      if (!held || held.record.session === session) spend(nonce);
    },
    /** What the nonce's drag holds, once; null when it is spent, expired, unknown after the wait. */
    async redeem(nonce) {
      if (typeof nonce !== "string" || !NONCE.test(nonce) || spent.has(nonce)) return null;
      if (live.has(nonce)) return take(nonce);
      if (waiting.has(nonce) || waiting.size >= max) return null;
      await new Promise((resolve) => {
        const timer = setTimeout(resolve, lateMs);
        waiting.set(nonce, () => {
          clearTimeout(timer);
          resolve();
        });
      });
      waiting.delete(nonce);
      return take(nonce);
    },
    dropSession(session) {
      for (const [nonce, held] of live) if (held.record.session === session) spend(nonce);
    },
    dropRoot(root) {
      for (const [nonce, held] of live) if (held.record.root === root) spend(nonce);
    },
  };
}
