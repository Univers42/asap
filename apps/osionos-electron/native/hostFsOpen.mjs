// The `open {root, rel}` op on a local root (ADR 0113 BF4–BF12): main alone decides whether a file opens
// in the web tab or as a file. The browser is chosen only when the type table names a browser type and
// the first bytes, read through the same LP4-confined fd serve uses, agree (BF6 BF7); anything else is
// `{viewer:"file", why}` so the app shows the reason and "Open as text / hex" (BF9).
import fsp from "node:fs/promises";
import path from "node:path";
import types from "../desktop-browser-types.js";
import serve from "../desktop-browser-preview-serve.js";
import { refusedFor } from "./hostFsWhy.mjs";

const { browserTypeOf, typeOf, sniffConfirms, SNIFF_BYTES } = types;
const { resolveFile, openChecked, MAX_BYTES } = serve;

// BF12: main's own bookkeeping and the engine logins are never served, whatever their extension.
const PRIVATE_NAMES = new Set([".git", ".asap", "engine-logins.txt"]);
const isPrivateName = (name) => PRIVATE_NAMES.has(name.toLowerCase()) || name.startsWith(".asap-") || name.endsWith(".asap-tmp");

/** True when any segment of `rel` names a private entry (BF12); checked on the asked and the real path. */
export function touchesPrivate(rel) {
  return rel.split(/[\\/]/u).some((segment) => segment !== "" && isPrivateName(segment));
}

const asFile = (why) => ({ viewer: "file", why });

/** The first ≤1024 bytes of the file at `real`, read through a handle whose dev/ino match the stat. */
async function headOf(real) {
  const checked = await resolveFile(fsp, path.dirname(real), [path.basename(real)]);
  if (!checked) return null;
  const { handle, size } = await openChecked(fsp, checked);
  try {
    const length = Number(size < BigInt(SNIFF_BYTES) ? size : BigInt(SNIFF_BYTES));
    const { buffer, bytesRead } = await handle.read(Buffer.alloc(length), 0, length, 0);
    return { size, head: buffer.subarray(0, bytesRead) };
  } finally {
    await handle.close();
  }
}

/**
 * The answer for `real`, resolved inside `rootReal` from `rel` (`.git` already refused); a link is
 * judged by both the name asked and the name it resolves to.
 * HTML gets a folder token so relative assets load (LP2); every other browser type a one-file token.
 */
export async function openLocal({ rootReal, rel, real, preview }) {
  if (!(await fsp.stat(real)).isFile()) throw refusedFor("not-previewable");
  // BF46: audio and video open as a file until the media spike (S2) rules on a player.
  if (typeOf(path.basename(real)).kind === "media") return asFile("media");
  const type = browserTypeOf(path.basename(real));
  if (!type) return asFile(null);
  if (touchesPrivate(rel) || touchesPrivate(path.relative(rootReal, real))) throw refusedFor("private");
  if (typeof preview !== "function") return asFile("no-web-tab");
  const read = await headOf(real);
  if (!read) throw refusedFor("not-previewable");
  if (read.size > BigInt(MAX_BYTES)) return asFile("too-large");
  if (!sniffConfirms(path.basename(real), read.head)) return asFile("mismatch");
  const single = type.kind !== "html";
  const url = preview(path.dirname(real), path.basename(real), single ? { single: true } : undefined);
  return url ? { viewer: "browser", url } : asFile("no-web-tab");
}
