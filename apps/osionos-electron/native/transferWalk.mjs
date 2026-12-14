// What a copy takes from its source (groot ruling machines-writes MW24): files and folders only, walked
// with lstat so a link is never followed. Links, special files, `.git` and names the destination could
// not hold are skipped and counted, so the box can say what stays behind. Caps refuse a walk that would
// run for minutes before the box even shows.
import { lstat, readdir } from "node:fs/promises";
import path from "node:path";
import { fsFail } from "./.generated/hostfs/fs-errors.mjs";
import { isWritableName } from "./remoteNames.mjs";
import { refusedFor } from "./hostFsWhy.mjs";

const CAPS = Object.freeze({ entries: 20_000, bytes: 2 * 1024 ** 3, depth: 32 });
// PATH_MAX less its NUL: 1024 on macOS, 4096 on Linux.
const MAX_PATH_BYTES = { darwin: 1023 };
const LINUX_PATH_BYTES = 4095;
// Room for the longest name a paste may take instead (" copy 100").
const COPY_ROOM = 9;

const kindOf = (info) => {
  if (info.isSymbolicLink()) return "link";
  if (info.isDirectory()) return "dir";
  return info.isFile() ? "file" : "special";
};

// The name as text, or null when its bytes do not survive a UTF-8 round trip or exceed 255.
const nameOf = (bytes) => {
  const name = bytes.toString("utf8");
  return isWritableName(name) && Buffer.from(name, "utf8").equals(bytes) ? name : null;
};

function createWalk({ platform, baseBytes, caps }) {
  const limit = { ...CAPS, ...caps };
  const maxPath = (MAX_PATH_BYTES[platform] ?? LINUX_PATH_BYTES) - COPY_ROOM;
  const walked = { items: [], bytes: 0, skipped: { links: 0, specials: 0, git: 0, names: 0 }, holdsGit: false };
  const take = (rel, kind, size) => {
    walked.items.push({ rel, kind, size });
    walked.bytes += size;
    if (walked.items.length > limit.entries || walked.bytes > limit.bytes) throw refusedFor("too-large");
  };
  const fits = (rel) => baseBytes + 1 + Buffer.byteLength(rel, "utf8") <= maxPath;
  async function visit(dir, relDir, depth) {
    if (depth > limit.depth) throw refusedFor("too-large");
    const names = await readdir(dir, { encoding: "buffer" }).catch((error) => { throw fsFail(error); });
    names.sort(Buffer.compare);
    for (const bytes of names) await entry(dir, relDir, depth, bytes);
  }
  async function entry(dir, relDir, depth, bytes) {
    const name = nameOf(bytes);
    if (name === ".git") {
      walked.skipped.git += 1;
      walked.holdsGit = true;
      return;
    }
    const rel = name === null ? null : relDir === "" ? name : `${relDir}/${name}`;
    if (rel === null || !fits(rel)) {
      walked.skipped.names += 1;
      return;
    }
    const abs = path.join(dir, name);
    const info = await lstat(abs).catch((error) => { throw fsFail(error); });
    const kind = kindOf(info);
    if (kind === "link" || kind === "special") {
      walked.skipped[kind === "link" ? "links" : "specials"] += 1;
      return;
    }
    take(rel, kind, kind === "file" ? info.size : 0);
    if (kind === "dir") await visit(abs, rel, depth + 1);
  }
  return { walked, visit, take };
}

/**
 * The walk of `source` (an absolute path): `{folder, items:[{rel, kind, size}], bytes, skipped,
 * holdsGit}`. A file is one item at rel "". `baseBytes` is the length of the path the source lands
 * at, so a path the destination could not hold is skipped rather than failing halfway.
 */
export async function walkTransfer(source, { platform = process.platform, baseBytes, caps = {} }) {
  const info = await lstat(source).catch((error) => { throw fsFail(error); });
  const kind = kindOf(info);
  if (kind === "link") throw refusedFor("link");
  if (kind === "special") throw fsFail("Unsupported");
  const walk = createWalk({ platform, baseBytes, caps });
  if (kind === "file") walk.take("", "file", info.size);
  else await walk.visit(source, "", 1);
  return { folder: kind === "dir", ...walk.walked };
}
