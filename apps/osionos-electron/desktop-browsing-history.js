"use strict";
// The web tab's browsing history (ADR 0114 LS10–LS13, LS15): main alone writes it, one JSON file
// per profile and signed-in user in userData, never localStorage and never the account sync. The
// app reads one snapshot per launcher open and an append per visit (LS14, the IPC module).

const fs = require("node:fs");
const path = require("node:path");
const { MAX_URL } = require("./desktop-browser-url");

const MAX_VISITS = 5_000;
const MAX_BYTES = 1024 * 1024;
const MAX_TITLE = 200;
// Caveat: a crash inside this window loses the visits since the last write; the history is a
// ranking aid, so a second of it is not worth a disk write per navigation.
const WRITE_DELAY_MS = 1_000;
// The launcher's own frecency model (app frecency.ts, ruling LC14): a 30-day half-life, so the
// two tables compare directly when the launcher merges them.
const LAMBDA = Math.LN2 / (30 * 86_400_000);
const USER_ID = /^[A-Za-z0-9_-]{1,128}$/u;
const PROFILE = /^[a-z]{1,32}$/u;
// C0 and C1 controls, and every bidi control that could reorder a row's text (LS11).
const UNSPOKEN = /[\p{Cc}؜‎‏‪-‮⁦-⁩]/gu;

/** LS10: scheme://host[:port]/path of a web page, or null; query, fragment and userinfo go. */
function historyUrl(raw) {
  if (typeof raw !== "string" || raw.length > MAX_URL) return null;
  let url;
  try { url = new URL(raw); } catch { return null; }
  if ((url.protocol !== "http:" && url.protocol !== "https:") || url.hostname === "") return null;
  return `${url.protocol}//${url.host}${url.pathname}`;
}

/** LS11: plain text, controls and bidi controls removed, at most 200 characters. */
function historyTitle(raw) {
  if (typeof raw !== "string") return "";
  return Array.from(raw.replace(UNSPOKEN, "").trim()).slice(0, MAX_TITLE).join("");
}

const nextFrecency = (previous, now) => (previous === undefined ? now : now + Math.log(Math.exp(LAMBDA * (previous - now)) + 1) / LAMBDA);

// A file that is not ours in every field reads as empty (LS12): a hand edit or a torn disk must
// not put a javascript: URL or a non-number into the launcher.
function parseVisits(text) {
  const visits = new Map();
  let stored;
  try { stored = JSON.parse(text); } catch { return visits; }
  if (!stored || !Array.isArray(stored.visits)) return visits;
  for (const entry of stored.visits) {
    const url = historyUrl(entry && entry.url);
    if (!url || url !== entry.url || typeof entry.title !== "string" || !Number.isFinite(entry.frecency)) return new Map();
    visits.set(url, { url, title: historyTitle(entry.title), frecency: entry.frecency });
  }
  return visits;
}

const byFrecency = (a, b) => b.frecency - a.frecency;

// Keeps the most frecent visits that fit in MAX_BYTES once written; drops the rest from `visits`.
function fitted(visits) {
  const kept = [...visits.values()].sort(byFrecency);
  let bytes = Buffer.byteLength('{"visits":[]}');
  for (let i = 0; i < kept.length; i += 1) {
    bytes += Buffer.byteLength(JSON.stringify(kept[i])) + 1;
    if (bytes > MAX_BYTES) {
      for (const dropped of kept.splice(i)) visits.delete(dropped.url);
      break;
    }
  }
  return kept;
}

function evictLeastFrecent(visits) {
  let least = null;
  for (const visit of visits.values()) if (!least || visit.frecency < least.frecency) least = visit;
  if (least) visits.delete(least.url);
}

function createBrowsingHistory({ dir, profile, now = Date.now, timers = globalThis }) {
  if (!PROFILE.test(profile)) throw new Error("A browsing history needs a profile name.");
  let user = null;
  let visits = new Map();
  let timer = null;
  // Every disk step runs in this one chain, so a clear never races a write into a new file.
  let disk = Promise.resolve();
  const fileOf = (id) => path.join(dir, `${profile}-${id}.json`);
  const queue = (step) => {
    disk = disk.then(step).catch((e) => console.error("[history]", e.message));
    return disk;
  };

  function scheduleWrite() {
    if (timer) timers.clearTimeout(timer);
    timer = timers.setTimeout(() => { timer = null; writeNow(); }, WRITE_DELAY_MS);
  }

  function writeNow() {
    if (!user) return disk;
    const file = fileOf(user);
    const text = JSON.stringify({ visits: fitted(visits) });
    return queue(async () => {
      await fs.promises.mkdir(dir, { recursive: true, mode: 0o700 });
      await fs.promises.writeFile(`${file}.tmp`, text, { mode: 0o600 });
      await fs.promises.rename(`${file}.tmp`, file);
    });
  }

  function flush() {
    if (!timer) return disk;
    timers.clearTimeout(timer);
    timer = null;
    return writeNow();
  }

  /** The signed-in user whose file visits go to; null records nothing. Settles once the last
   *  user's pending visits are on disk. */
  function setUser(id) {
    if (id !== null && !(typeof id === "string" && USER_ID.test(id))) throw new Error("A browsing history needs a plain user id.");
    if (id === user) return disk;
    const written = flush();
    user = id;
    visits = new Map();
    if (!id) return written;
    let text = "";
    try { text = fs.readFileSync(fileOf(id), "utf8"); } catch { /* no history yet */ }
    visits = parseVisits(text);
    return written;
  }

  function visit(rawUrl) {
    const url = historyUrl(rawUrl);
    if (!user || !url) return null;
    const known = visits.get(url);
    const entry = { url, title: known ? known.title : "", frecency: nextFrecency(known && known.frecency, now()) };
    visits.delete(url);
    if (visits.size >= MAX_VISITS) evictLeastFrecent(visits);
    visits.set(url, entry);
    scheduleWrite();
    return { ...entry };
  }

  function retitle(rawUrl, rawTitle) {
    const known = user && visits.get(historyUrl(rawUrl));
    const title = historyTitle(rawTitle);
    if (!known || known.title === title) return null;
    known.title = title;
    scheduleWrite();
    return { ...known };
  }

  const snapshot = () => [...visits.values()].sort(byFrecency).map((entry) => ({ ...entry }));

  const unlink = (file) => fs.promises.rm(file, { force: true });

  /** LS15: deletes `id`'s file; the current user's visits go with it. */
  function forget(id) {
    if (!(typeof id === "string" && USER_ID.test(id))) return disk;
    if (id === user) {
      if (timer) timers.clearTimeout(timer);
      timer = null;
      visits = new Map();
    }
    return queue(() => Promise.all([unlink(fileOf(id)), unlink(`${fileOf(id)}.tmp`)]));
  }

  const clear = () => (user ? forget(user) : disk);

  return { setUser, visit, retitle, snapshot, clear, forget, flush };
}

module.exports = { createBrowsingHistory, historyUrl, historyTitle, MAX_VISITS, MAX_BYTES, WRITE_DELAY_MS };
