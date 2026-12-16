// Delete inside one "This computer" root (ruling 2026-12-13 disk file tabs, amendment D, LF49-LF51,
// LF56-LF59; machines-writes MW3). The entry goes to the system Trash through the injected `trash`
// (Electron's shell.trashItem) or stays where it is: no path here reaches rm, unlink or rmdir, and a
// missing or failing Trash is a refusal, never a permanent delete (LF56). Main walks the entry before
// its own box, names it from its own records with the exact count (LF57, LF58), and takes its
// (dev, ino, kind) and count again in the root's queue; any change answers Conflict (LF59).
// Caveat: U7 and U8 are unmeasured. A link is refused on every platform, so a link cannot be
// deleted from the frame at all (over-refusal). A `trash` that deletes permanently instead of moving
// (gio on a Linux mount with no `.Trash-$uid`) looks like success here, since an absent entry is all
// main can see afterwards (under-report): LF61(iv) on the package measures it. The check in the queue
// and the Trash call are two steps, so an entry swapped in between by a same-user program goes to
// the Trash (LF53's named residual). An op past the session deadline answers Interrupted while the
// Trash call may still finish.
import { lstat } from "node:fs/promises";
import path from "node:path";
import { isFsRel } from "./.generated/hostfs/fs-wire.mjs";
import { isInside } from "./.generated/hostfs/fs-confine.mjs";
import { fsFail } from "./.generated/hostfs/fs-errors.mjs";
import { GateRefusal } from "./hostFsLimits.mjs";
import { touchesGit } from "./hostFsWrites.mjs";
import { refusalOf, refusedFor } from "./hostFsWhy.mjs";
import { entryOf, pageRefusal, walkedOrRefused } from "./hostFsEntryChecks.mjs";

/**
 * MW3's one seam: the why `info` (an lstat) may not go to `platform`'s Trash, or null. A measured U7
 * outcome per platform lands here; none is measured yet, so a link is refused everywhere and
 * `platform` is not read yet.
 */
export function trashRefusal(info, platform) {
  return info.isSymbolicLink() ? "link" : null;
}

const kindOf = (info) => (info.isDirectory() ? "folder" : info.isFile() ? "file" : "other");

/**
 * LF59's identity of an entry across one open box, from a bigint lstat: (dev, ino, kind) plus the change
 * time, since a file removed and written again while the box is open gets its inode number back on ext4
 * (the LF59 and SR3 tests). An edit during the box changes it too, so the owner's yes covers what they
 * saw. A clip outlives edits, so transfers use birth time instead (transferLocalEnd identify).
 * Caveat: on a disk with coarse ctime and no stable inodes (FAT, exFAT), a swap within one tick still
 * reads as the same entry.
 */
export const heldIdentity = (info) => `${info.dev}:${info.ino}:${kindOf(info)}:${info.ctimeNs}`;

// The entry a delete names, read fresh, and what it is: never the root by any spelling (LF49), never
// a `.git` (LF51), never what the MW3 seam refuses.
async function identified(real, rel, platform) {
  if (rel === "" || !isFsRel(rel)) throw fsFail("PermissionDenied");
  if (touchesGit(rel)) throw refusedFor("git");
  const entry = await entryOf(real, rel);
  const info = await lstat(entry, { bigint: true }).catch((error) => { throw fsFail(error); });
  const why = trashRefusal(info, platform);
  if (why) throw refusedFor(why);
  return { entry, folder: info.isDirectory(), identity: heldIdentity(info) };
}

// What may go: a folder only when asked recursively, never another root or workspace folder (LF51,
// LF58), never a page of a workspace root (LF54); the answer is the folder's exact count (LF57).
async function counted({ entry, folder }, recursive, { claimedDirs, pages }) {
  if (folder && !recursive) throw fsFail("IsADirectory");
  if ((await claimedDirs()).some((dirOf) => isInside(entry, dirOf))) throw fsFail("PermissionDenied");
  if (pages && (await pageRefusal(entry, null, folder))) throw refusedFor("page");
  return folder ? (await walkedOrRefused(entry, pages)).entries : 0;
}

// LF57: main's own box, worded from its records, through the app's one box limiter (LF29).
async function ownerSaysYes({ describe, inOneBox, confirmDelete }, rootId, { rel, folder, count }) {
  const root = await describe(rootId);
  if (!root) throw fsFail("PermissionDenied");
  const box = { label: root.label, name: path.posix.basename(rel), ...(folder && { folder, count }) };
  const asked = await inOneBox(() => confirmDelete(box));
  if (asked.refused) throw fsFail("Interrupted");
  return asked.answer === true;
}

// LF56, MW3: a rejection, or an entry still there once the Trash answered, is no-trash.
export async function intoTrash(trash, entry) {
  try {
    await trash(entry);
  } catch {
    throw refusedFor("no-trash");
  }
  const left = await lstat(entry).then(() => true, (error) => error?.code !== "ENOENT");
  if (left) throw refusedFor("no-trash");
}

// deps: the folder ops' own (platform, editable, enqueue), the LF50 queue `inTurn`, the fresh LF51 and
// LF54 reads, and the box side: `describe` (the root's record), `inOneBox`, `confirmDelete`, `trash`.
export function createDelete(deps) {
  const { platform, editable, enqueue, inTurn, claimedDirs, isWorkspaceRoot, trash } = deps;
  return async function remove(session, request) {
    const { root } = request;
    try {
      // LF49: Windows splits on `\` too, which the wire's segment rule does not see.
      if (platform === "win32") return { error: "ReadOnly" };
      if (typeof trash !== "function") throw refusedFor("no-trash");
      const real = await editable(root);
      const reads = { claimedDirs, pages: isWorkspaceRoot(root) };
      const before = await identified(real, request.rel, platform);
      const count = await counted(before, request.recursive, reads);
      const box = { rel: request.rel, folder: before.folder, count };
      if (!(await ownerSaysYes(deps, root, box))) return { ok: true, deleted: false };
      return await enqueue(session, () => inTurn(`root:${real}`, async () => {
        // LF59: the same entry, unchanged, or nothing goes; identity is compared before any rule, so
        // a file swapped for a folder answers Conflict rather than the folder's own refusal.
        const again = await identified(await editable(root), request.rel, platform);
        if (again.entry !== before.entry || again.identity !== before.identity) throw fsFail("Conflict");
        if ((await counted(again, request.recursive, reads)) !== count) throw fsFail("Conflict");
        await intoTrash(trash, again.entry);
        return { deleted: true };
      }));
    } catch (error) {
      if (error instanceof GateRefusal) throw error;
      return refusalOf(error);
    }
  };
}
