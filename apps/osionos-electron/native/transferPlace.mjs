// The bytes of one copied file and where they land (groot ruling machines-writes MW25, MW26, MW28).
// A paste never replaces: the temp is opened exclusive and lands under the first name the file system
// itself says is free (a hard link, an exclusive copy, or mkdir then rename for a folder), so a file
// created at that name a moment before still wins. Bytes are hashed as read and read back after fsync.
import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { copyFile, link, mkdir, open, rename, rm, unlink } from "node:fs/promises";
import path from "node:path";
import { fsFail } from "./.generated/hostfs/fs-errors.mjs";

const CHUNK = 256 * 1024;
const MAX_COPIES = 100;
// What a file system without hard links answers to link(2): FAT and exFAT, some network mounts.
const NO_LINKS = new Set(["EPERM", "ENOTSUP", "EOPNOTSUPP", "EXDEV", "EMLINK", "ENOSYS"]);

/** `a.txt` as its nth copy: 0 is itself, 1 `a copy.txt`, 2 `a copy 2.txt`; null past 100. */
export function copyName(name, nth) {
  if (nth === 0) return name;
  if (nth > MAX_COPIES) return null;
  const dot = name.lastIndexOf(".");
  const [stem, ext] = dot > 0 ? [name.slice(0, dot), name.slice(dot)] : [name, ""];
  return `${stem} ${nth === 1 ? "copy" : `copy ${nth}`}${ext}`;
}

export async function hashOf(file) {
  const hash = createHash("sha256");
  const handle = await open(file, "r");
  try {
    for await (const chunk of handle.createReadStream({ highWaterMark: CHUNK, autoClose: false })) hash.update(chunk);
  } finally {
    await handle.close();
  }
  return hash.digest("hex");
}

async function copyHashed(source, target, written) {
  const hash = createHash("sha256");
  const input = await open(source, "r");
  try {
    const buffer = Buffer.allocUnsafe(CHUNK);
    for (;;) {
      const { bytesRead } = await input.read(buffer, 0, CHUNK, null);
      if (bytesRead === 0) break;
      const chunk = buffer.subarray(0, bytesRead);
      hash.update(chunk);
      await target.write(written(chunk));
    }
  } finally {
    await input.close();
  }
  await target.sync();
  return hash.digest("hex");
}

/**
 * Copies `source` into a new `out` with mode 0644 (MW26: no run, setuid or setgid bit survives) and
 * answers the sha256 of what was read. `written` is the test seam that corrupts bytes on the way.
 */
export async function writeVerified(source, out, { written = (chunk) => chunk } = {}) {
  const target = await open(out, "wx", 0o644);
  let digest;
  try {
    await target.chmod(0o644);
    digest = await copyHashed(source, target, written);
  } catch (error) {
    await target.close().catch(() => {});
    await rm(out, { force: true });
    throw error;
  }
  await target.close();
  if ((await hashOf(out)) !== digest) {
    await rm(out, { force: true });
    throw fsFail("Conflict");
  }
  return digest;
}

async function syncDir(dir) {
  const handle = await open(dir, "r");
  try {
    await handle.sync();
  } catch (error) {
    // Some file systems refuse fsync on a folder; the entry is in place, durability is best-effort.
    if (error?.code !== "EINVAL" && error?.code !== "ENOTSUP") throw error;
  } finally {
    await handle.close();
  }
}

async function placeFile(temp, final, ops) {
  try {
    await ops.link(temp, final);
  } catch (error) {
    if (!NO_LINKS.has(error?.code)) throw error;
    await ops.copyFile(temp, final, constants.COPYFILE_EXCL);
  }
  await ops.unlink(temp);
}

async function placeDir(temp, final, ops) {
  await ops.mkdir(final);
  // rename(2) of a folder replaces only an empty folder: the one just made. Filled meanwhile, it fails.
  await ops.rename(temp, final);
}

/** Lands `temp` in `dir` under `name` or its first free copy name; answers the name it took. */
export async function placeUnderFreeName(temp, dir, name, folder, overrides = {}) {
  const ops = { link, copyFile, mkdir, rename, unlink, ...overrides };
  for (let nth = 0; nth <= MAX_COPIES; nth += 1) {
    const taken = copyName(name, nth);
    try {
      await (folder ? placeDir : placeFile)(temp, path.join(dir, taken), ops);
    } catch (error) {
      if (error?.code === "EEXIST") continue;
      throw error;
    }
    await syncDir(dir);
    return taken;
  }
  throw fsFail("AlreadyExists");
}
