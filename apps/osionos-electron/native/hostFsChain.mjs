// Ruling R265 (asap #265): on this computer a folder on the way that other accounts can change is
// announced when a file tab opens, never a reason to refuse a save. Make private… runs the machines'
// plan (remotePrivate.mjs) over this computer's own folders, through a folder fd, behind main's box.
// Caveat: advisory. A folder changed after the tab opened is seen at the next open, and an ACL is
// never read (R263), so a folder an ACL opens to others passes.
import { constants } from "node:fs";
import { lstat, open, readdir } from "node:fs/promises";
import path from "node:path";
import { fsFail } from "./.generated/hostfs/fs-errors.mjs";
import { GateRefusal } from "./hostFsLimits.mjs";
import { supported } from "./hostFsMode.mjs";
import { saveLanding } from "./hostFsWrites.mjs";
import { refusalOf } from "./hostFsWhy.mjs";
import { cannotRepair, finishPrivate, planPrivate, privateBox } from "./remotePrivate.mjs";
import { ancestry, readPrivateGroup } from "./remoteTrust.mjs";

const { O_DIRECTORY, O_NOFOLLOW, O_RDONLY } = constants;
const kindOf = (stats) => (stats.isDirectory() ? "dir" : stats.isFile() ? "file" : stats.isSymbolicLink() ? "symlink" : "other");
const nodeOf = (stats) => ({ kind: kindOf(stats), uid: stats.uid, gid: stats.gid, mode: stats.mode & 0o7777, size: stats.size });
const wire = (work) => work().catch((error) => { throw fsFail(error); });

async function readWhole(at, admit) {
  const handle = await open(at, O_RDONLY | O_NOFOLLOW);
  try {
    const { kind, size } = nodeOf(await handle.stat());
    if (!admit({ kind, size })) return null;
    const bytes = Buffer.alloc(size);
    const { bytesRead } = await handle.read(bytes, 0, size, 0);
    return bytes.subarray(0, bytesRead);
  } finally {
    await handle.close();
  }
}

/** The machines' client contract answered by this computer: LSTAT, a folder's own fd, and rule A's /etc reads. */
export const localNodes = Object.freeze({
  inspect: (at) => wire(async () => nodeOf(await lstat(at))),
  openRead: (at) => wire(() => open(at, O_RDONLY | O_DIRECTORY | O_NOFOLLOW)),
  inspectHandle: async (handle) => nodeOf(await handle.stat()),
  setMode: (handle, mode) => handle.chmod(mode),
  closeHandle: (handle) => handle.close(),
  list: (at) => wire(async () => ({ entries: (await readdir(at)).map((name) => ({ name })), skipped: 0, truncated: false })),
  readFile: (at, { admit }) => wire(() => readWhole(at, admit)),
});

export function createChainOps({ roots, editable, served, inOneBox, confirmPrivate, tellCannotRepair, platform, uid, gid = process.getgid?.(), nodes = localNodes, log = console.warn }) {
  // Per run, never stored (R265 item 5): the real folder paths whose line the owner dismissed.
  const dismissed = new Set();

  const dirOf = async (real, rel) => path.dirname(await saveLanding(real, rel));

  // R265: macOS gives every account the shared primary group staff, so no folder is excused there.
  async function planFor(real, rel) {
    const dir = await dirOf(real, rel);
    const group = platform === "linux" ? await readPrivateGroup(nodes, { uid, gid }, log) : null;
    const identity = { uid, gid, group };
    const paths = ancestry(dir);
    const found = await Promise.all(paths.map((at) => nodes.inspect(at)));
    return { ...planPrivate(found, paths, identity), dir, identity, client: nodes };
  }

  async function answer(session, work) {
    if (session.scope !== null || !supported(platform, uid)) return { error: "Unsupported" };
    try {
      return await work();
    } catch (error) {
      if (error instanceof GateRefusal) throw error;
      return refusalOf(error);
    }
  }

  async function tell({ path: at, repair }) {
    const asked = await inOneBox(() => tellCannotRepair({ machine: null, path: at, repair }));
    return asked.refused ? { error: "Interrupted" } : cannotRepair(repair);
  }

  return {
    chainCheck: (session, { root, rel }) => answer(session, async () => {
      const plan = await planFor(await served(root), rel);
      if (dismissed.has(plan.dir)) return { ok: true, shared: false };
      if (plan.repair) return { ok: true, shared: true, repair: plan.repair };
      return { ok: true, shared: plan.folders.length > 0 };
    }),
    dismissChain: (session, { root, rel }) => answer(session, async () => {
      dismissed.add(await dirOf(await served(root), rel));
      return { ok: true };
    }),
    makePrivate: (session, { root, rel }) => answer(session, async () => {
      const plan = await planFor(await editable(root), rel);
      if (plan.repair) return tell(plan);
      if (!plan.folders.length) return { ok: true, private: true, changed: 0, of: 0 };
      const folder = await roots.describe(root);
      if (!folder) return { error: "PermissionDenied" };
      const asked = await inOneBox(() => confirmPrivate(privateBox(folder, null, plan)));
      if (asked.refused) return { error: "Interrupted" };
      if (asked.answer !== true) return { ok: true, private: false };
      const done = await finishPrivate(nodes, plan);
      return done.repair ? tell(done) : done;
    }),
  };
}
