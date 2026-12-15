// One owned file's own write bit, changed through a file descriptor (ruling os-permissions-change FC3, FC6,
// FC7, FC13). A mode change by path follows links and reaches through hard links (measured), so this opens the
// entry without following it, checks it is the file the queue inspected, and flips only 0o200.
import { constants } from "node:fs";
import { access, lstat, open } from "node:fs/promises";
import { dirname } from "node:path";
import { fsFail } from "./.generated/hostfs/fs-errors.mjs";
import { touchesGit } from "./hostFsWrites.mjs";

export const MODE_PLATFORMS = new Set(["linux", "darwin"]);

export function supported(platform, uid) {
  return MODE_PLATFORMS.has(platform) && Number.isInteger(uid) && uid > 0;
}

async function eligible({ platform, uid, entry, rel, expect }, lift) {
  if (!supported(platform, uid) || touchesGit(rel)) return false;
  const info = expect ?? await lstat(entry);
  if (!info.isFile() || info.uid !== uid || info.nlink !== 1 || (info.mode & 0o6000)) return false;
  if (Boolean(info.mode & 0o200) === lift) return false;
  await access(dirname(entry), constants.W_OK | constants.X_OK);
  return true;
}

export async function liftCause(options) {
  try {
    if (!await eligible(options, true)) return false;
    // FP10 combines ACLs, flags and mounts. Only EACCES can be an absent owner bit.
    try {
      await access(options.entry, constants.W_OK);
      return false;
    } catch (error) {
      if (error.code !== "EACCES") return false;
    }
    return await options.isReadOnly(options.entry, false) === true;
  } catch {
    return false;
  }
}

export async function lockable(options) {
  try {
    return await eligible(options, false);
  } catch {
    return false;
  }
}

export async function changeOwnerWrite(entry, { lift, expect, verify }) {
  const fd = await open(entry, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const info = await fd.stat();
    const matches = ["dev", "ino", "uid", "nlink", "mode"].every((key) => info[key] === expect[key]);
    if (!info.isFile() || info.nlink !== 1 || !matches) throw fsFail("Conflict");
    const mode = info.mode & 0o7777;
    await fd.chmod(lift ? mode | 0o200 : mode & ~0o200);
    try {
      const readOnly = await verify();
      if (lift && readOnly !== false) throw fsFail("PermissionDenied");
      return { readOnly };
    } catch (error) {
      // A replacement at the name must never receive the original file's permissions.
      await fd.chmod(mode);
      throw fsFail(error);
    }
  } finally {
    await fd.close();
  }
}
