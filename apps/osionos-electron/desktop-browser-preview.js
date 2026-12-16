"use strict";
// The local-file preview's tokens (ADR 0112 LP8, LP9, LP13). A token names one folder's subtree for
// asap-preview://<token>/<path> (HTML), one file of it, or one machine file held in memory (ADR 0113
// BF24, BF13-cap3); it is bound to the first web tab that opens it and dies with that tab,
// at quit, or 60 s after minting when no tab took it. Nothing here touches the disk or electron.

const crypto = require("node:crypto");

// LP6: main.js registers this scheme standard and secure only. stream and supportFetchAPI stay off
// (the viewer rendered without them, ADR 0112 Measured); corsEnabled, bypassCSP and
// allowServiceWorkers are never set. test/browser-wiring.test.js pins the registration.
const PREVIEW_SCHEME = "asap-preview";
const BASE32 = "abcdefghijklmnopqrstuvwxyz234567";
// A letter first, so a token never parses as an IP literal (LP8); no userinfo, port, query or fragment.
const PREVIEW_URL = /^asap-preview:\/\/(p[a-z2-7]{26})(?:\/[^?#]*)?$/u;
const UNBOUND_MS = 60 * 1000;
const MAX_TOKENS = 64;
// BF13-cap3: the most machine-preview bytes main holds at once, across every window and tab.
const BUFFER_BUDGET = 48 << 20;
// BF35: the most link reads one machine page's token makes, misses included.
// Caveat: a page with more than 256 distinct assets renders partially (the rest answer 429).
const TOKEN_READS = 256;

const tokenOf = (url) => {
  const match = typeof url === "string" ? PREVIEW_URL.exec(url) : null;
  return match ? match[1] : null;
};
// asap #245 FR15: a load the page makes may carry a query or a fragment (a cache-busting
// `font.woff2?v=3`, which the handler already ignores), so two URLs are compared without them. The
// token still comes from the authority alone. tokenOf stays strict for what main is asked to open (LP13).
const withoutSuffix = (url) => (typeof url === "string" ? url.replace(/[?#][\s\S]*$/u, "") : url);
const sameToken = (a, b) => {
  const token = tokenOf(withoutSuffix(a));
  return token !== null && token === tokenOf(withoutSuffix(b));
};
// asap #245 FR2: the one CORS-enabled scheme of a preview, the same token and path as its page's
// asap-preview URL; main.js registers it { standard, secure, corsEnabled } and nothing more.
const FONT_SCHEME = "asap-font";
const fontUrlOf = (previewUrl) => String(previewUrl).replace(/^asap-preview:/u, `${FONT_SCHEME}:`);
const previewUrlOf = (fontUrl) => String(fontUrl).replace(/^asap-font:/u, `${PREVIEW_SCHEME}:`);

function base32(bytes) {
  let bits = 0;
  let value = 0;
  let out = "";
  for (const byte of bytes) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      out += BASE32[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  return bits > 0 ? out + BASE32[(value << (5 - bits)) & 31] : out;
}

/** A fresh token: a letter, then 128 random bits in base32 (LP8); the live server's path token too (HL23). */
const newToken = (randomBytes = crypto.randomBytes) => `p${base32(randomBytes(16))}`;

/** clearOrigin(origin) is the partition's clearStorageData, called once per dead token. */
function createPreviewRegistry({ randomBytes = crypto.randomBytes, timers = globalThis, clearOrigin = () => {} } = {}) {
  // Insertion order is minting order, so the first unbound entry is the oldest.
  const tokens = new Map();
  // BF35: machine-page cache items no answer is streaming, oldest first; the first to go for room.
  const idle = new Map();

  function kill(token) {
    const entry = tokens.get(token);
    if (!entry) return;
    if (entry.timer) timers.clearTimeout(entry.timer);
    tokens.delete(token);
    entry.buffer = null;
    if (entry.cache) {
      for (const item of entry.cache.values()) idle.delete(item);
      entry.cache.clear();
      entry.holds.clear();
      entry.draining.clear();
    }
    clearOrigin(`${PREVIEW_SCHEME}://${token}`);
  }

  // LP9 names only the unbound case. Caveat: with all 64 bound to open tabs, the oldest bound token
  // goes, and that tab's next reload or asset answers 404.
  function makeRoom() {
    if (tokens.size < MAX_TOKENS) return;
    const unbound = [...tokens].find(([, entry]) => entry.tabId === null);
    kill(unbound ? unbound[0] : tokens.keys().next().value);
  }

  function startUnbound(token) {
    const timer = timers.setTimeout(() => kill(token), UNBOUND_MS);
    // An unbound token never holds the process open at quit.
    if (timer && typeof timer.unref === "function") timer.unref();
    return timer;
  }

  const urlOf = (token, name) => `${PREVIEW_SCHEME}://${token}/${encodeURIComponent(name)}`;

  /** single: the token serves `name` only, never its folder (BF24). */
  function mint(folder, name, { single = false } = {}) {
    makeRoom();
    const token = newToken(randomBytes);
    tokens.set(token, { folder, only: single ? name : null, buffer: null, bytes: 0, tabId: null, timer: startUnbound(token) });
    return urlOf(token, name);
  }

  // What a reservation may not evict: whole-file buffers, pending asset reads, assets being streamed.
  function reserved() {
    let sum = 0;
    for (const entry of tokens.values()) {
      sum += entry.bytes;
      if (!entry.cache) continue;
      for (const hold of entry.holds) sum += hold.bytes;
      for (const item of entry.cache.values()) if (item.pins > 0) sum += item.bytes;
      for (const item of entry.draining) sum += item.bytes;
    }
    return sum;
  }
  const idleBytes = () => { let sum = 0; for (const item of idle.keys()) sum += item.bytes; return sum; };

  // BF36: room for `bytes` by evicting idle cache items oldest-first; never a pinned one.
  function roomFor(bytes) {
    if (reserved() + bytes > BUFFER_BUDGET) return false;
    for (const [item, owner] of idle) {
      if (reserved() + idleBytes() + bytes <= BUFFER_BUDGET) break;
      idle.delete(item);
      owner.cache.delete(item.key);
    }
    return true;
  }

  // BF13-cap3: the bytes are reserved before the read, under a token that serves nothing until it is
  // filled; past the budget the answer is null (busy), never an eviction. The token dying (its tab
  // closed, LP9 room, quit) is how a read in flight learns it was cancelled (cap7).
  function reserve(bytes) {
    if (!roomFor(bytes)) return null;
    makeRoom();
    const token = newToken(randomBytes);
    const entry = { folder: null, only: null, buffer: null, bytes, pending: true, tabId: null, timer: null };
    tokens.set(token, entry);
    return {
      dead: () => tokens.get(token) !== entry,
      release: () => { if (tokens.get(token) === entry) kill(token); },
      fill(buffer, name) {
        if (tokens.get(token) !== entry) return null;
        Object.assign(entry, { buffer, only: name, pending: false, timer: startUnbound(token) });
        return urlOf(token, name);
      },
    };
  }

  // BF31 BF35 BF36: a machine page's token. `source.fetch(segments, machine)` reads one asset over the
  // link; `machine` is what the asap-preview handler and the fetch share: the per-token read count, the
  // cache keyed by the asked path, and reservations that die with the token (BF40).
  function machineOf(token, entry) {
    const live = () => tokens.get(token) === entry;
    const pin = (item) => { idle.delete(item); item.pins += 1; return item; };
    return {
      dead: () => !live(),
      spend: () => live() && entry.reads++ < TOKEN_READS,
      cached: (key) => { const item = live() ? entry.cache.get(key) : null; return item ? pin(item) : null; },
      unpin(item) {
        if (item.pins === 0) return;
        item.pins -= 1;
        if (item.pins === 0) entry.draining.delete(item);
        if (item.pins === 0 && live() && entry.cache.get(item.key) === item) idle.set(item, entry);
      },
      reserve(bytes) {
        if (!live() || !roomFor(bytes)) return null;
        const hold = { bytes };
        entry.holds.add(hold);
        const holds = () => live() && entry.holds.has(hold);
        return {
          dead: () => !holds(),
          release: () => { entry.holds.delete(hold); },
          fill(key, buffer, type) {
            if (!holds()) return null;
            entry.holds.delete(hold);
            const item = { key, buffer, type, bytes, pins: 1 };
            const old = entry.cache.get(key);
            if (old) idle.delete(old);
            entry.cache.set(key, item);
            return item;
          },
        };
      },
    };
  }

  /** A machine page (BF31): `name` is the page under the token's folder, served through `source`. */
  function mintSource(source, name) {
    makeRoom();
    const token = newToken(randomBytes);
    const entry = { folder: null, only: null, buffer: null, bytes: 0, tabId: null, timer: startUnbound(token), source, reads: 0, cache: new Map(), holds: new Set(), draining: new Set() };
    entry.machine = machineOf(token, entry);
    tokens.set(token, entry);
    return urlOf(token, name);
  }

  const entryOf = (url) => tokens.get(tokenOf(url)) || null;
  const isBoundTo = (url, tabId) => { const entry = entryOf(url); return Boolean(entry) && entry.tabId === tabId; };

  /** Binds an unbound token to tabId; true when the URL is live and now this tab's. */
  function claim(url, tabId) {
    const entry = entryOf(url);
    if (!entry || (entry.tabId !== null && entry.tabId !== tabId)) return false;
    if (entry.timer) timers.clearTimeout(entry.timer);
    entry.timer = null;
    entry.tabId = tabId;
    return true;
  }

  // HL4/HL7: only the owning tab drops a machine page's cache and read count; a file token reads
  // the disk on every ask, so it has nothing to drop. An item still streaming moves to `draining`,
  // counted against the budget until its answer ends. An unbound token keeps its 60 s timer.
  function refresh(token, byTab) {
    const entry = tokens.get(token);
    if (!entry) return "gone";
    if (entry.tabId === null || entry.tabId !== byTab) return "not-owner";
    if (!entry.cache) return "ok";
    for (const item of entry.cache.values()) {
      idle.delete(item);
      if (item.pins > 0) entry.draining.add(item);
    }
    entry.cache.clear();
    entry.reads = 0;
    return "ok";
  }

  /** null when tabId may open url, else the openPreview reason (LP13). */
  function refusalFor(url, tabId) {
    if (tokenOf(url) === null) return "refused-scheme";
    const entry = entryOf(url);
    if (!entry) return "ended";
    return entry.tabId === null || entry.tabId === tabId ? null : "refused-scheme";
  }

  return {
    mint, claim, isBoundTo, refusalFor, refresh,
    folderOf: (token) => (tokens.get(token) || { folder: null }).folder,
    entryOf: (token) => tokens.get(token) || null,
    reserve,
    mintSource,
    reservedBytes: reserved,
    releaseTab: (tabId) => { for (const [token, entry] of tokens) if (entry.tabId === tabId) kill(token); },
    killAll: () => { for (const token of [...tokens.keys()]) kill(token); },
    size: () => tokens.size,
  };
}

module.exports = { createPreviewRegistry, newToken, tokenOf, sameToken, PREVIEW_SCHEME, FONT_SCHEME, fontUrlOf, previewUrlOf, BUFFER_BUDGET };
