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

const tokenOf = (url) => {
  const match = typeof url === "string" ? PREVIEW_URL.exec(url) : null;
  return match ? match[1] : null;
};
const sameToken = (a, b) => {
  const token = tokenOf(a);
  return token !== null && token === tokenOf(b);
};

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

/** clearOrigin(origin) is the partition's clearStorageData, called once per dead token. */
function createPreviewRegistry({ randomBytes = crypto.randomBytes, timers = globalThis, clearOrigin = () => {} } = {}) {
  // Insertion order is minting order, so the first unbound entry is the oldest.
  const tokens = new Map();

  function kill(token) {
    const entry = tokens.get(token);
    if (!entry) return;
    if (entry.timer) timers.clearTimeout(entry.timer);
    tokens.delete(token);
    entry.buffer = null;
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
    const token = `p${base32(randomBytes(16))}`;
    tokens.set(token, { folder, only: single ? name : null, buffer: null, bytes: 0, tabId: null, timer: startUnbound(token) });
    return urlOf(token, name);
  }

  const reserved = () => { let sum = 0; for (const entry of tokens.values()) sum += entry.bytes; return sum; };

  // BF13-cap3: the bytes are reserved before the read, under a token that serves nothing until it is
  // filled; past the budget the answer is null (busy), never an eviction. The token dying (its tab
  // closed, LP9 room, quit) is how a read in flight learns it was cancelled (cap7).
  function reserve(bytes) {
    if (reserved() + bytes > BUFFER_BUDGET) return null;
    makeRoom();
    const token = `p${base32(randomBytes(16))}`;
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

  /** null when tabId may open url, else the openPreview reason (LP13). */
  function refusalFor(url, tabId) {
    if (tokenOf(url) === null) return "refused-scheme";
    const entry = entryOf(url);
    if (!entry) return "ended";
    return entry.tabId === null || entry.tabId === tabId ? null : "refused-scheme";
  }

  return {
    mint, claim, isBoundTo, refusalFor,
    folderOf: (token) => (tokens.get(token) || { folder: null }).folder,
    entryOf: (token) => tokens.get(token) || null,
    reserve,
    reservedBytes: reserved,
    releaseTab: (tabId) => { for (const [token, entry] of tokens) if (entry.tabId === tabId) kill(token); },
    killAll: () => { for (const token of [...tokens.keys()]) kill(token); },
    size: () => tokens.size,
  };
}

module.exports = { createPreviewRegistry, tokenOf, sameToken, PREVIEW_SCHEME, BUFFER_BUDGET };
