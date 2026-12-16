// Tells the app which pages changed on disk under it (groot ADR 0092 F16): an edit in another
// editor, a sync client, a `git pull`. Any event in the folder schedules one rescan of the
// store; the store's change log, not the event, says what changed, so the app's own writes
// (already absorbed by the store) are never reported back, and a burst of events is one scan.
// Caveat: fs.watch can drop events (network shares, some FUSE mounts, inotify watch limits on
// Linux), so a pass also runs every `rescanMs` (a stat pass: only changed files are read); a change there shows up within that
// period instead of within `debounceMs`. Where recursive watching is refused, only the
// periodic rescan runs.
import { watch } from "node:fs";
import { basename } from "node:path";
import { BOARDS_DIR } from "./boardFiles.mjs";
import { LOCK_FILE } from "./folderLock.mjs";

// The app's own bookkeeping in the folder: the open-folder lock (F15) and atomic-write temps.
const isBookkeeping = (name) => name === LOCK_FILE || name.endsWith(".asap-tmp");
// A whiteboard save is not a page change (ruling embedded-brain-board EB14): the boards folder
// holds no page, and rescanning 20 000 pages per stroke saved would stall the app.
const isBoard = (relative) => relative.split(/[\\/]/, 1)[0] === BOARDS_DIR;

export function watchWorkspace({ root, store, onChange, debounceMs = 150, rescanMs = 60_000, onError = console.error }) {
  let timer = null;
  function flush() {
    timer = null;
    try { store.reconcile(); } catch (e) { onError("[workspace-watch] rescan failed", root, e); return; }
    const change = store.takeChanges();
    if (change.changed.length || change.removed.length) onChange(change);
  }
  const poke = () => { timer ??= setTimeout(flush, debounceMs); };
  // RW3: an event marks the store stale at once, so a request before the debounced flush runs
  // its own pass instead of answering from the cache.
  const onEvent = () => { store.invalidate?.(); poke(); };
  let watcher = null;
  try {
    watcher = watch(root, { recursive: true }, (_event, name) => { if (!name || !(isBookkeeping(basename(String(name))) || isBoard(String(name)))) onEvent(); });
    watcher.on("error", (e) => { store.setWatched?.(false); onError("[workspace-watch] watcher stopped; periodic rescan only", root, e); watcher.close(); });
    store.setWatched?.(true);
  } catch (e) { onError("[workspace-watch] no recursive watch; periodic rescan only", root, e); }
  const periodic = setInterval(poke, rescanMs);
  periodic.unref?.();
  return {
    close() { store.setWatched?.(false); watcher?.close(); clearInterval(periodic); clearTimeout(timer); },
  };
}
