// The ops a files frame browses with (ADR 0098): the roots it may see, list, stat, read, a folder
// watch and its end, the page a file belongs to, and taking a root away. Each runs in its session's
// queue (hostFsSessions), so the queue's limits and deadline hold for all of them.
import { resolveTarget } from "./.generated/hostfs/fs-confine.mjs";
import { fsFail } from "./.generated/hostfs/fs-errors.mjs";

const readOnlyOn = (platform, listed) => (platform === "win32" ? listed.map((root) => ({ ...root, readOnly: true })) : listed);

export function createReadOps({ roots, spaces, ops, platform, rootOf, transfers, endWatchesOf, broadcast }) {
  return {
    // LF49: every structural write on a Windows folder answers ReadOnly, so the menu offers none.
    roots: async () => ({ roots: readOnlyOn(platform, spaces.markWorkspaces(await roots.list())) }),
    list: async (_s, { root, rel }) => ops.list(await rootOf(root), rel),
    stat: async (_s, { root, rel }) => ops.stat(await rootOf(root), rel),
    read: async (_s, { root, rel, offset, length }) => ops.read(await rootOf(root), rel, offset, length),
    watch: async (session, { root, rel }) => {
      const dir = await resolveTarget(await rootOf(root), rel);
      const watch = session.watches.add(dir);
      if (watch === null) throw fsFail("NoSpace");
      session.watchRoots.set(watch, root);
      return { watch };
    },
    unwatch: async (session, { watch }) => {
      session.watchRoots.delete(watch);
      if (!session.watches.remove(watch)) throw fsFail("NotFound");
      return {};
    },
    pageOf: async (_s, { root, rel }) => spaces.pageOf(root, rel),
    removeRoot: async (_s, { root }) => {
      spaces.detachRoot(root);
      await roots.remove(root);
      transfers.dropRoot(root);
      endWatchesOf(root);
      broadcast({ op: "roots" });
      return {};
    },
  };
}
