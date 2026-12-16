// Reads the shortcut file an owner dropped on the Apps desktop (Apps OS S3, ruling apps-os AO41).
// Main gets a path from the page and trusts nothing about it: the file is opened without
// following a link and without waiting on a pipe, must be a regular file of at most 64 KiB, and
// only its address and name ever leave this module. Nothing is executed or opened.

import { constants, promises as fs } from "node:fs";
import path from "node:path";

export const SHORTCUT_MAX_BYTES = 64 * 1024;
const SHORTCUT_TYPES = [".url", ".webloc", ".desktop"];
const refuse = (reason) => ({ ok: false, reason });

// Windows has neither flag (undefined there). Caveat: on Windows a link is refused by an lstat
// before the open, so a file swapped for a link between the two is followed.
const OPEN_FLAGS = constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0);

async function readRegularFile(file) {
  if ((await fs.lstat(file)).isSymbolicLink()) return null;
  const handle = await fs.open(file, OPEN_FLAGS);
  try {
    const stat = await handle.stat();
    if (!stat.isFile() || stat.size > SHORTCUT_MAX_BYTES) return stat.isFile() ? "too_large" : null;
    // One byte more than the limit: a file that grew after the stat is still refused.
    const buffer = Buffer.alloc(SHORTCUT_MAX_BYTES + 1);
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
    return bytesRead > SHORTCUT_MAX_BYTES ? "too_large" : new Uint8Array(buffer.buffer, buffer.byteOffset, bytesRead);
  } finally {
    await handle.close();
  }
}

// The file to read for a dropped path: the shortcut itself, or the Info.plist of a macOS app
// bundle when nothing inside the bundle is a link to somewhere else.
async function shortcutFile(dropped) {
  const lower = dropped.toLowerCase();
  if (SHORTCUT_TYPES.some((type) => lower.endsWith(type))) return dropped;
  if (!lower.replace(/[\\/]+$/, "").endsWith(".app")) return null;
  const plist = path.join(dropped, "Contents", "Info.plist");
  const [real, bundle] = await Promise.all([fs.realpath(plist), fs.realpath(dropped)]);
  return real === path.join(bundle, "Contents", "Info.plist") ? real : null;
}

// parse(fileName, bytes) => { ok, url, name } | { ok: false, reason }: the app's own reader
// (droppedApp.ts through the codec). Resolves to { ok: true, url, name } or { ok: false, reason },
// never rejects.
export async function readDroppedShortcut(dropped, { parse }) {
  if (typeof dropped !== "string" || dropped === "" || dropped.includes("\0") || !path.isAbsolute(dropped)) return refuse("unsupported");
  try {
    const file = await shortcutFile(dropped);
    if (!file) return refuse("unsupported");
    const bytes = await readRegularFile(file);
    if (bytes === null || typeof bytes === "string") return refuse(bytes ?? "unsupported");
    const parsed = parse(file, bytes);
    return parsed.ok ? { ok: true, url: String(parsed.url), name: String(parsed.name) } : refuse(String(parsed.reason));
  } catch {
    // A missing file, a link (ELOOP), a refused read: all the same to the page.
    return refuse("unsupported");
  }
}
