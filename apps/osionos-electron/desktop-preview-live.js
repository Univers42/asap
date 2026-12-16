"use strict";
// ADR 0112 HL8: a live preview tab of a folder on this computer reloads when a file under the
// token's root changes on disk; a single-file token (PDF, image) reloads only for its own file.
// Every reload goes through the HL6 pace, refreshes the token as its own tab (HL4) and puts the
// scroll back when the page came back at the same address (HL10). A machine page has no watcher
// (the SFTP lane stays single): it reloads on the app's own save of a file under its folder on that
// machine (asap #242), so a save by another program there is not followed.
// Caveat: fs.watch drops events past Linux's inotify watch limit, on network shares and on some
// FUSE mounts; there the page does not follow saves and the toolbar's reload still works. An HTML
// file opened at the top of a big tree ($HOME) watches that whole tree.
const { watch: fsWatch } = require("node:fs");
const { posix } = require("node:path");
const { tokenOf } = require("./desktop-browser-preview.js");
const { createReloadGate } = require("./desktop-preview-reload.js");
const { captureScroll, restoreScroll } = require("./desktop-preview-scroll.js");

const SETTLE_MS = 150;
// Caveat: a page still loading after this is restored no scroll; the reload itself is not stopped.
const STOP_MS = 10_000;

/** false for a hidden segment or the app's own save temps; `only` is a single-file token's name. */
function isWatchedChange(name, only) {
  if (only !== null && only !== undefined) return name === only;
  if (!name) return true;
  const segments = String(name).split(/[\\/]/u);
  return !segments.some((part) => part.startsWith(".")) && !name.endsWith(".asap-tmp");
}

// The first of the two: did-finish-load is the main frame's load, so the restore does not wait for a
// slow subframe; did-stop-loading still ends the wait for a load that failed.
const LOADED = ["did-finish-load", "did-stop-loading"];

function loaded(wc, timers) {
  return new Promise((resolve) => {
    const done = () => { timers.clearTimeout(timer); for (const name of LOADED) wc.removeListener(name, done); resolve(); };
    const timer = timers.setTimeout(done, STOP_MS);
    for (const name of LOADED) wc.once(name, done);
  });
}

function createPreviewLive({ previews, contentsOf, timers = globalThis, now = Date.now, watch = fsWatch, report = (error) => console.warn("live preview failed:", error.message) }) {
  const gate = createReloadGate({ timers, now, report });
  const followed = new Map();

  async function reloadNow(tab, wc) {
    const url = wc.getURL();
    if (previews.refresh(tokenOf(url), tab.id) !== "ok") return;
    const pos = await captureScroll(wc, report);
    const load = loaded(wc, timers);
    wc.reload();
    await load;
    if (!wc.isDestroyed() && wc.getURL() === url) await restoreScroll(wc, pos, report);
  }

  function reload(tab) {
    const wc = contentsOf(tab);
    const token = wc ? tokenOf(wc.getURL()) : null;
    if (!token) return false;
    gate.request(token, () => (wc.isDestroyed() ? null : reloadNow(tab, wc)));
    return true;
  }

  function forget(tabId) {
    const state = followed.get(tabId);
    if (!state) return;
    followed.delete(tabId);
    if (state.timer) timers.clearTimeout(state.timer);
    state.watcher?.close();
    gate.drop(state.token);
  }

  function follow(tab, url) {
    forget(tab.id);
    const token = tokenOf(url);
    const entry = token ? previews.entryOf(token) : null;
    const scope = entry?.source?.scope;
    if (entry && !entry.folder && scope) followed.set(tab.id, { token, timer: null, watcher: null, scope, tab });
    if (!entry || !entry.folder) return;
    const state = { token, timer: null, watcher: null };
    const onChange = (_event, name) => {
      if (followed.get(tab.id) !== state || !isWatchedChange(name, entry.only)) return;
      state.timer ??= timers.setTimeout(() => { state.timer = null; reload(tab); }, SETTLE_MS);
    };
    try {
      state.watcher = watch(entry.folder, { recursive: entry.only === null, persistent: false }, onChange);
    } catch (error) {
      report(error);
      return;
    }
    if (typeof state.watcher.on === "function") state.watcher.on("error", (error) => { report(error); forget(tab.id); });
    followed.set(tab.id, state);
  }

  // A save main landed on `machine` at the absolute posix `path` (remoteEdits onSaved).
  function saved({ machine, path }) {
    for (const state of followed.values()) {
      const { scope } = state;
      if (!scope || scope.machine !== machine || typeof path !== "string") continue;
      const rel = posix.relative(scope.folder, path);
      if (!rel || rel.startsWith("..") || posix.isAbsolute(rel) || !isWatchedChange(rel, null)) continue;
      state.timer ??= timers.setTimeout(() => { state.timer = null; reload(state.tab); }, SETTLE_MS);
    }
  }

  return { follow, forget, reload, saved };
}

module.exports = { createPreviewLive, isWatchedChange };
