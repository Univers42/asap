// A machine folder's watch (ruling machines-ssh MS24). SFTP v3 has no change notification, so a
// watch re-lists its folder every 5 s through the link's run() and announces what differs with
// fs-watch's messages: `changed` with the names, or one `rescan` past 64 names. A watch polls only
// while its socket holds it; unwatch, a closed session or a dropped root stops it at once, and a
// dropped root or machine sends that watch the last rescan a gone folder gets (F12).
//
// Caveat: a change that keeps the name, the kind, the size and the mtime second (a same-length
// rewrite within one second) is never announced, and a change shows up to 5 s late. The cost is
// one READDIR round trip per watched folder per 5 s per session, up to 32 per machine.
import { WATCH_LIMITS } from "./.generated/hostfs/fs-watch.mjs";
import { isOurTemp } from "./remoteNames.mjs";

export const POLL_LIMITS = Object.freeze({ intervalMs: 5000, perMachine: 32, maxNames: WATCH_LIMITS.maxNames });
// The folder itself is gone: the same last rescan fs-watch sends when the kernel drops a watch.
const GONE = new Set(["NotFound", "NotADirectory", "PermissionDenied"]);
// Caveat: a socket's local watch ids count up from 1 and never reach 2^32 in one session, so the
// two kinds never share an id; a session making four billion local watches would collide.
const FIRST_ID = 2 ** 32;

// Our own temps (MW20) never reach a page as a change; a save is announced by its file alone.
const snapshotOf = (listing) => new Map(listing.entries.filter((entry) => !isOurTemp(entry.name)).map((entry) => [entry.name, `${entry.kind}:${entry.size}:${entry.mtimeMs}`]));

function changedNames(before, after) {
  const names = [];
  for (const [name, seen] of after) if (before.get(name) !== seen) names.push(name);
  for (const name of before.keys()) if (!after.has(name)) names.push(name);
  return names;
}

export function createPollHub({ schedule = setTimeout, cancel = clearTimeout, limits = POLL_LIMITS } = {}) {
  const perMachine = new Map();
  const sockets = new Set();

  function forSocket(send) {
    let nextId = FIRST_ID;
    const watches = new Map();

    function drop(id) {
      const watch = watches.get(id);
      if (!watch) return false;
      watches.delete(id);
      if (watch.timer) cancel(watch.timer);
      perMachine.set(watch.machine, perMachine.get(watch.machine) - 1);
      return true;
    }

    // Caveat: a refused or failed poll (link offline, a deadline) is skipped and retried next round,
    // so a change made while the link is down is announced on the first poll after it is back.
    async function poll(id) {
      const watch = watches.get(id);
      watch.timer = null;
      let listing = null;
      let gone = false;
      try { listing = await watch.relist(); } catch (error) { gone = GONE.has(error?.wireCode); }
      if (watches.get(id) !== watch) return;
      if (gone) { drop(id); send({ op: "rescan", watch: id }); return; }
      if (listing) announce(id, watch, snapshotOf(listing));
      watch.timer = schedule(() => poll(id), limits.intervalMs);
    }

    function announce(id, watch, after) {
      const names = changedNames(watch.snapshot, after);
      watch.snapshot = after;
      if (names.length > limits.maxNames) send({ op: "rescan", watch: id });
      else if (names.length) send({ op: "changed", watch: id, names });
    }

    /** A watch id, or null when the machine already holds its 32 (the caller answers NoSpace). */
    function add({ machine, root = null, relist, first }) {
      const held = perMachine.get(machine) ?? 0;
      if (held >= limits.perMachine) return null;
      perMachine.set(machine, held + 1);
      const id = ++nextId;
      const watch = { machine, root, relist, snapshot: snapshotOf(first), timer: null };
      watches.set(id, watch);
      watch.timer = schedule(() => poll(id), limits.intervalMs);
      return id;
    }

    const handle = {
      add, remove: drop, has: (id) => watches.has(id),
      closeAll: () => { for (const id of [...watches.keys()]) drop(id); sockets.delete(handle); },
      dropWhere: (match) => {
        for (const [id, watch] of [...watches]) if (match(watch) && drop(id)) send({ op: "rescan", watch: id });
      },
    };
    sockets.add(handle);
    return handle;
  }

  /** Ends every socket's watches that `match` ({machine, root}), as a removed root or machine does. */
  const dropWhere = (match) => { for (const socket of sockets) socket.dropWhere(match); };

  return { forSocket, dropWhere };
}
