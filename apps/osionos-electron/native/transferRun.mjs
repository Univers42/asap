// One checked copy or cut, run to its end (groot ruling machines-writes MW25-MW30, MW32). The temp is
// journaled before it exists, every file is copied verified under its own save queue so a save to it
// waits, and the copy lands under a free name. A cut sends its source to the Trash only after the
// copy is placed: whole when nothing changed, else file by file, keeping and naming what was edited.
// Caveat: a file edited between its re-hash and the Trash call goes to the Trash with its edit (a
// same-user race, LF53's named residual); the copy holds the bytes from before the edit.
import { randomUUID } from "node:crypto";
import { chmod, mkdir, rm, statfs, writeFile } from "node:fs/promises";
import path from "node:path";
import { fsFail } from "./.generated/hostfs/fs-errors.mjs";
import { tempName } from "./remoteNames.mjs";
import { hashOf, placeUnderFreeName, writeVerified } from "./transferPlace.mjs";
import { walkTransfer } from "./transferWalk.mjs";
import { intoTrash } from "./hostFsDeletes.mjs";
import { refusedFor } from "./hostFsWhy.mjs";

// Caveat: free space is read once before the first byte; another writer can fill the disk meanwhile,
// which then fails the copy with NoSpace and removes the temp (MW27).
const HEADROOM = 1.01;

export async function freeBytesOf(dir) {
  const info = await statfs(dir);
  return info.bavail * info.bsize;
}

// MW30, U8: a cut learns its source's Trash works before its box, so a copy is never placed to find
// out after. A zero-byte file made beside the source (same folder, so the same volume's Trash) must
// leave its place through the Trash; when it does not, it is removed here and the cut is refused.
// Caveat: the probe stays in the Trash, one empty `.asap-trash-check-*` per cut, since trashItem
// names no way back. A Trash that takes a file and later refuses the source still fails after the
// copy is placed (a volume unmounted between, or a folder the Trash rejects): the answer is then
// no-trash with the copy placed and the source where it was, both kept.
export async function trashTakesBeside(trash, entry) {
  const probe = path.join(path.dirname(entry), `.asap-trash-check-${randomUUID()}`);
  await writeFile(probe, "", { flag: "wx" }).catch((error) => { throw fsFail(error); });
  try {
    await intoTrash(trash, probe);
  } catch (error) {
    await rm(probe, { force: true });
    throw error;
  }
}

export const under = (base, rel) => (rel === "" ? base : path.join(base, rel));

// EEXIST inside a fresh temp means two source names fold to one on the destination (MW25's clash).
const clashOr = (error) => {
  throw error?.code === "EEXIST" ? refusedFor("name-clash") : error;
};

export async function madeDir(dir) {
  await mkdir(dir);
  await chmod(dir, 0o755);
}

// Fills `temp` from `entry`: answers each file's sha256 by its rel. A failure removes the temp.
async function filled({ journal, inTurnFile, report }, { id, temp, entry, walk }) {
  const digests = new Map();
  const files = walk.items.filter((item) => item.kind === "file");
  const copyOne = async (item) => {
    digests.set(item.rel, await writeVerified(under(entry, item.rel), under(temp, item.rel)).catch(clashOr));
    report({ done: digests.size, total: files.length });
  };
  const writing = () => journal.record({ id, temp, phase: "writing" });
  try {
    if (!walk.folder) {
      // A save to the file waits for the copy, which holds the bytes from before it (MW32).
      await inTurnFile(entry, async () => { await writing(); await copyOne(walk.items[0]); });
      return digests;
    }
    await writing();
    await madeDir(temp);
    for (const item of walk.items) {
      if (item.kind === "dir") await madeDir(path.join(temp, item.rel));
      else await inTurnFile(path.join(entry, item.rel), () => copyOne(item));
    }
    return digests;
  } catch (error) {
    await rm(temp, { recursive: true, force: true });
    throw error;
  }
}

async function unchanged(entry, digests) {
  const changed = [];
  for (const [rel, digest] of digests) {
    if ((await hashOf(under(entry, rel)).catch(() => null)) !== digest) changed.push(rel);
  }
  return changed;
}

// MW30: the source goes whole only when its walk and every file are as copied and nothing was
// skipped; otherwise each unchanged file goes alone and the rest stays. Answers the kept rels.
export async function trashedSource({ trash, platform }, { entry, walk, digests, sourceRel }) {
  const changed = await unchanged(entry, digests);
  const again = await walkTransfer(entry, { platform, baseBytes: 0 }).catch(() => null);
  const skipped = Object.values(walk.skipped).some((count) => count > 0);
  if (!skipped && changed.length === 0 && again?.items.length === walk.items.length) {
    await intoTrash(trash, entry);
    return [];
  }
  for (const rel of digests.keys()) {
    if (!changed.includes(rel)) await intoTrash(trash, under(entry, rel));
  }
  return changed.map((rel) => (rel === "" ? sourceRel : path.posix.join(sourceRel, rel)));
}

/**
 * Runs a checked transfer: `ends` is `{entry, sourceRel, destDir, name, walk}`; answers `{taken,
 * kept}`, the name the copy took and the source rels a cut kept. deps: journal, inTurnFile, report,
 * freeBytes, trash, platform.
 */
export async function runTransfer(deps, ends, cut) {
  const { entry, destDir, name, walk } = ends;
  if ((await deps.freeBytes(destDir)) < walk.bytes * HEADROOM) throw fsFail("NoSpace");
  const id = randomUUID();
  const temp = path.join(destDir, tempName("part"));
  const digests = await filled(deps, { id, temp, entry, walk });
  let taken;
  try {
    taken = await placeUnderFreeName(temp, destDir, name, walk.folder);
  } catch (error) {
    await rm(temp, { recursive: true, force: true });
    throw fsFail(error);
  }
  await deps.journal.record({ id, temp, phase: "placed" });
  if (!cut) return { taken, kept: [] };
  await deps.journal.record({ id, temp, phase: "deleting" });
  const kept = await trashedSource(deps, { ...ends, digests });
  await deps.journal.record({ id, temp, phase: "done" });
  return { taken, kept };
}
