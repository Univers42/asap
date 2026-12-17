"use strict";
// A grant main hands out for one use: (holder, value) is admitted once, within ttlMs of being
// granted. The page menu uses it twice: a save main started (holder = the webContents, value = the
// URL it asked; WM6) and a link it offered to open in a new tab (holder = the tab id; WM1).
// Caveat: a grant is matched by value alone, so a page that starts its own download of the very URL
// the owner just chose to save, inside the window, uses the owner's grant and the owner's own save
// is then refused; the file still goes where the owner picks, never where the page picks.

const GRANT_MS = 10000;

function createOneShotGrants({ now = Date.now, ttlMs = GRANT_MS } = {}) {
  const grants = new Map();
  const forget = (holder, value) => {
    const values = grants.get(holder);
    if (!values) return;
    values.delete(value);
    if (values.size === 0) grants.delete(holder);
  };
  const sweep = () => {
    for (const [holder, values] of grants) for (const [value, until] of values) if (until <= now()) forget(holder, value);
  };
  return {
    grant(holder, value) {
      sweep();
      if (!grants.has(holder)) grants.set(holder, new Map());
      grants.get(holder).set(value, now() + ttlMs);
    },
    take(holder, value) {
      sweep();
      const held = grants.get(holder)?.has(value) === true;
      if (held) forget(holder, value);
      return held;
    },
  };
}

module.exports = { createOneShotGrants, GRANT_MS };
