"use strict";
// The local-file preview's tokens (ADR 0112 LP8, LP9, LP13). A token names one folder's subtree for
// asap-preview://<token>/<path>; it is bound to the first web tab that opens it and dies with that tab,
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
    clearOrigin(`${PREVIEW_SCHEME}://${token}`);
  }

  // LP9 names only the unbound case. Caveat: with all 64 bound to open tabs, the oldest bound token
  // goes, and that tab's next reload or asset answers 404.
  function makeRoom() {
    if (tokens.size < MAX_TOKENS) return;
    const unbound = [...tokens].find(([, entry]) => entry.tabId === null);
    kill(unbound ? unbound[0] : tokens.keys().next().value);
  }

  function mint(folder, name) {
    makeRoom();
    const token = `p${base32(randomBytes(16))}`;
    const timer = timers.setTimeout(() => kill(token), UNBOUND_MS);
    // An unbound token never holds the process open at quit.
    if (timer && typeof timer.unref === "function") timer.unref();
    tokens.set(token, { folder, tabId: null, timer });
    return `${PREVIEW_SCHEME}://${token}/${encodeURIComponent(name)}`;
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
    releaseTab: (tabId) => { for (const [token, entry] of tokens) if (entry.tabId === tabId) kill(token); },
    killAll: () => { for (const token of [...tokens.keys()]) kill(token); },
    size: () => tokens.size,
  };
}

module.exports = { createPreviewRegistry, tokenOf, sameToken, PREVIEW_SCHEME };
