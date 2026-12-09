// Tells the app which pages changed on disk under it (groot ADR 0092 F16): an edit in another
// editor, a sync client, a `git pull`. Any event in the folder schedules one rescan of the
// store; the store's change log, not the event, says what changed, so the app's own writes
// (already absorbed by the store) are never reported back, and a burst of events is one scan.
// Caveat: fs.watch can drop events (network shares, some FUSE mounts, inotify watch limits on
// Linux), so a full rescan also runs every `rescanMs`; a change there shows up within that
// period instead of within `debounceMs`. Where recursive watching is refused, only the
// periodic rescan runs.
import { watch } from "node:fs";
import { basename } from "node:path";
import { LOCK_FILE } from "./folderLock.mjs";

// The app's own bookkeeping in the folder: the open-folder lock (F15) and atomic-write temps.
const isBookkeeping = (name) => name === LOCK_FILE || name.endsWith(".asap-tmp");

export function watchWorkspace({ root, store, onChange, debounceMs = 150, rescanMs = 60_000, onError = console.error }) {
  let timer = null;
  function flush() {
    timer = null;
    try { store.reconcile(); } catch (e) { onError("[workspace-watch] rescan failed", root, e); return; }
    const change = store.takeChanges();
    if (change.changed.length || change.removed.length) onChange(change);
  }
  const poke = () => { timer ??= setTimeout(flush, debounceMs); };
  let watcher = null;
  try {
    watcher = watch(root, { recursive: true }, (_event, name) => { if (!name || !isBookkeeping(basename(String(name)))) poke(); });
    watcher.on("error", (e) => { onError("[workspace-watch] watcher stopped; periodic rescan only", root, e); watcher.close(); });
  } catch (e) { onError("[workspace-watch] no recursive watch; periodic rescan only", root, e); }
  const periodic = setInterval(poke, rescanMs);
  periodic.unref?.();
  return {
    close() { watcher?.close(); clearInterval(periodic); clearTimeout(timer); },
  };
}
