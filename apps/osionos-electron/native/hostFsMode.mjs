// One owned file's own write bit, changed through a file descriptor (ruling os-permissions-change FC3, FC6,
// FC7, FC13). A mode change by path follows links and reaches through hard links (measured), so this opens the
// entry without following it, checks it is the file the queue inspected, and flips only 0o200. On macOS a
// Finder-locked file (uchg) is unlocked first, by path, in a folder no other account can write (R260).
import { constants } from "node:fs";
import { access, lstat, open } from "node:fs/promises";
import { dirname } from "node:path";
import { fsFail } from "./.generated/hostfs/fs-errors.mjs";
import { touchesGit } from "./hostFsWrites.mjs";

export const MODE_PLATFORMS = new Set(["linux", "darwin"]);

export function supported(platform, uid) {
  return MODE_PLATFORMS.has(platform) && Number.isInteger(uid) && uid > 0;
}

// The file's lstat when it is ours, plain, single-linked and in a folder we may write; else null.
async function owned({ platform, uid, entry, rel, expect }) {
  if (!supported(platform, uid) || touchesGit(rel)) return null;
  const info = expect ?? await lstat(entry);
  if (!info.isFile() || info.uid !== uid || info.nlink !== 1 || (info.mode & 0o6000)) return null;
  await access(dirname(entry), constants.W_OK | constants.X_OK);
  return info;
}

// R260: a Finder lock answers EPERM where an absent bit answers EACCES (measured 2026-12-16).
async function finderLockCause({ platform, entry, locks }) {
  if (platform !== "darwin" || !locks) return false;
  const folder = await lstat(dirname(entry));
  return (folder.mode & 0o022) === 0 && await locks.isLocked(entry);
}

/** true (the owner bit is absent), "locked" (a Finder lock, R260) or false: why Make writable… may run. */
export async function liftCause(options) {
  try {
    const info = await owned(options);
    if (!info) return false;
    // FP10 combines ACLs, flags and mounts. Only EACCES can be an absent owner bit.
    try {
      await access(options.entry, constants.W_OK);
      return false;
    } catch (error) {
      if (error.code === "EPERM") return (await finderLockCause(options)) ? "locked" : false;
      if (error.code !== "EACCES") return false;
    }
    if (info.mode & 0o200) return false;
    return await options.isReadOnly(options.entry, false) === true;
  } catch {
    return false;
  }
}

export async function lockable(options) {
  try {
    const info = await owned(options);
    return Boolean(info && (info.mode & 0o200));
  } catch {
    return false;
  }
}

// chflags works by path, so once unlocked the name must still be the file the fd holds (R260).
async function unlockSame(entry, held, locks) {
  await locks.set(entry, false);
  const now = await lstat(entry);
  if (now.dev !== held.dev || now.ino !== held.ino) throw fsFail("Conflict");
}

export async function changeOwnerWrite(entry, { lift, expect, verify, locked = false, locks = null }) {
  const fd = await open(entry, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const info = await fd.stat();
    const matches = ["dev", "ino", "uid", "nlink", "mode"].every((key) => info[key] === expect[key]);
    if (!info.isFile() || info.nlink !== 1 || !matches) throw fsFail("Conflict");
    const mode = info.mode & 0o7777;
    const target = lift ? mode | 0o200 : mode & ~0o200;
    if (locked) await unlockSame(entry, info, locks);
    if (target !== mode) await fd.chmod(target);
    try {
      const readOnly = await verify();
      if (lift && readOnly !== false) throw fsFail("PermissionDenied");
      return { readOnly };
    } catch (error) {
      // A replacement at the name must never receive the original file's permissions.
      if (target !== mode) await fd.chmod(mode);
      if (locked) await locks.set(entry, true);
      throw fsFail(error);
    }
  } finally {
    await fd.close();
  }
}
