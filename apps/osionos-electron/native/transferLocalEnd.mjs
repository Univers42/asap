// This computer as one end of a copy or cut whose other end is a machine folder (groot ruling
// machines-writes MW21-MW32): the same checks as a paste between two local roots, behind the shape
// transferAcross drives, so a byte never learns which side it came from.
import { lstat, open, rm } from "node:fs/promises";
import path from "node:path";
import { isFsRel } from "./.generated/hostfs/fs-wire.mjs";
import { isInside } from "./.generated/hostfs/fs-confine.mjs";
import { fsFail } from "./.generated/hostfs/fs-errors.mjs";
import { refusedFor } from "./hostFsWhy.mjs";
import { entryOf, isPage, relOf } from "./hostFsEntryChecks.mjs";
import { intoFolder } from "./hostFsMoves.mjs";
import { tempName } from "./remoteNames.mjs";
import { hashOf, placeUnderFreeName } from "./transferPlace.mjs";
import { walkTransfer } from "./transferWalk.mjs";
import { freeBytesOf, madeDir, trashTakesBeside, trashedSource, under } from "./transferRun.mjs";

const CHUNK = 256 * 1024;

// Caveat: identity is device, inode, birth time in ns and kind. A file removed and made again in
// the same nanosecond on a filesystem without birth times (birthtime 0) reads as the same entry.
export async function identify(real, rel) {
  if (rel === "" || !isFsRel(rel)) throw fsFail("PermissionDenied");
  const entry = await entryOf(real, rel);
  const info = await lstat(entry, { bigint: true }).catch((error) => { throw fsFail(error); });
  const kind = info.isDirectory() ? "dir" : info.isFile() ? "file" : "other";
  return { entry, identity: `${info.dev}:${info.ino}:${info.birthtimeNs}:${kind}` };
}

export const pageIn = (entry, walk) => isPage(entry) || walk.items.some((item) => isPage(item.rel));

async function* chunksOf(file) {
  const handle = await open(file, "r");
  try {
    const buffer = Buffer.allocUnsafe(CHUNK);
    for (;;) {
      const { bytesRead } = await handle.read(buffer, 0, CHUNK, null);
      if (bytesRead === 0) return;
      yield Buffer.from(buffer.subarray(0, bytesRead));
    }
  } finally {
    await handle.close();
  }
}

// MW26: a new file is 0644 whatever the source's bits; EEXIST inside a fresh temp is MW25's clash.
async function writerOf(file) {
  const handle = await open(file, "wx", 0o644).catch((error) => {
    throw error?.code === "EEXIST" ? refusedFor("name-clash") : fsFail(error);
  });
  await handle.chmod(0o644);
  return {
    write: (bytes) => handle.write(bytes),
    close: async () => { await handle.sync(); await handle.close(); },
    abort: () => handle.close().catch(() => {}),
  };
}

/** deps: platform, roots, editable, inTurnFile, trash, freeBytes, sensitiveRefusal. */
export function createLocalEnds(deps) {
  const freeBytes = deps.freeBytes ?? freeBytesOf;

  async function realOf(rootId, cut) {
    if (cut) return deps.editable(rootId);
    const real = await deps.roots.resolve(rootId);
    if (!real) throw fsFail("PermissionDenied");
    return real;
  }

  async function labelOf(rootId) {
    const found = await deps.roots.describe(rootId);
    if (!found) throw fsFail("PermissionDenied");
    return found.label;
  }

  async function source(rootId, rel, { cut, platform, baseBytes }) {
    if (cut && typeof deps.trash !== "function") throw refusedFor("no-trash");
    const { entry, identity } = await identify(await realOf(rootId, cut), rel);
    const walk = await walkTransfer(entry, { platform, baseBytes });
    if (cut && walk.holdsGit) throw refusedFor("git");
    if (cut && (await deps.roots.claimedDirs()).some((dir) => isInside(entry, dir))) throw fsFail("PermissionDenied");
    return {
      ...walk, identity, label: await labelOf(rootId), machineLabel: null, pages: pageIn(entry, walk),
      inTurn: (itemRel, work) => deps.inTurnFile(under(entry, itemRel), work),
      chunks: (itemRel) => chunksOf(under(entry, itemRel)),
      beforeBox: () => (cut ? trashTakesBeside(deps.trash, entry) : undefined),
      remove: ({ digests, sourceRel }) => trashedSource(deps, { entry, walk, digests, sourceRel }),
    };
  }

  async function dest(rootId, toDir) {
    const real = await deps.editable(rootId);
    const dir = await intoFolder(real, toDir);
    return {
      label: await labelOf(rootId), machine: null, platform: deps.platform,
      pathBytes: (name) => Buffer.byteLength(path.join(dir, name)),
      sensitive: (session, name, folder) => deps.sensitiveRefusal(session, rootId, relOf(real, path.join(dir, name)), { folder }),
      room: () => freeBytes(dir),
      temp: () => path.join(dir, tempName("part")),
      at: (temp, itemRel) => under(temp, itemRel),
      open: writerOf,
      mkdir: madeDir,
      hash: hashOf,
      place: (temp, name, folder) => placeUnderFreeName(temp, dir, name, folder),
      discard: (temp) => rm(temp, { recursive: true, force: true }),
      rel: (taken) => relOf(real, path.join(dir, taken)),
    };
  }

  return { source, dest };
}
