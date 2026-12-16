// One program's icon, read only when its tile asks (ruling apps-os AO115, AO119). macOS and
// Windows draw it themselves (Electron's file icon); Linux names it in the desktop entry and the
// icon theme folders hold it. The answer is a data URL for an <img>, kept in a disk cache keyed
// by the program's id and its file's mtime, so main holds no icon in memory.

import { constants, promises as fs } from "node:fs";
import path from "node:path";
import { PACKAGE_SHARES } from "./systemAppScan.mjs";

export const ICON_MAX_BYTES = 256 * 1024;
const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
// Smaller sizes first: a tile is 48 px, so 64 or 128 is sharp on a Retina-class screen and a
// fraction of a 256 file. Caveat: a theme that ships only other sizes (24x24, 512x512) or
// keeps its apps under a context other than "apps" is not found, and the tile shows a letter.
const SIZES = ["128x128", "64x64", "96x96", "256x256", "48x48", "scalable", "512x512"];
const THEMES = ["hicolor", "Adwaita", "Yaru", "breeze"];
const BARE_NAME = /^[\w.+-]{1,200}$/u;

const OPEN_FLAGS = constants.O_RDONLY | (constants.O_NONBLOCK ?? 0);

async function readSmall(file) {
  let handle;
  try {
    handle = await fs.open(file, OPEN_FLAGS);
    const stat = await handle.stat();
    if (!stat.isFile() || stat.size > ICON_MAX_BYTES) return null;
    return await handle.readFile();
  } catch {
    return null;
  } finally {
    await handle?.close();
  }
}

/** An image the page may show in an <img>: a PNG by its magic, an SVG by its tag, else null. */
export function imageUrl(bytes) {
  if (!bytes || bytes.length === 0) return null;
  if (bytes.subarray(0, 8).equals(PNG_MAGIC)) return `data:image/png;base64,${bytes.toString("base64")}`;
  const head = bytes.subarray(0, 512).toString("utf8").trimStart();
  if (/^(<\?xml[^>]*>\s*)?(<!--[\s\S]*?-->\s*)*(<!DOCTYPE[^>]*>\s*)?<svg[\s>]/iu.test(head)) return `data:image/svg+xml;base64,${bytes.toString("base64")}`;
  return null;
}

/** Where Linux keeps an icon named in a desktop entry, in the XDG icon-theme order. */
export function linuxIconCandidates(icon, deps) {
  const { env, home } = deps;
  if (path.isAbsolute(icon)) return /\.(png|svg)$/iu.test(icon) ? [icon] : [];
  if (!BARE_NAME.test(icon)) return [];
  const name = icon.replace(/\.(png|svg|xpm)$/iu, "");
  const bases = [path.join(home, ".local", "share"), env.XDG_DATA_HOME, ...(env.XDG_DATA_DIRS || "/usr/local/share:/usr/share").split(":"), ...(deps.shares ?? PACKAGE_SHARES)]
    .filter(Boolean).map((base) => path.join(base, "icons"));
  const out = [];
  for (const theme of THEMES) for (const base of [...new Set(bases)]) for (const size of SIZES) for (const ext of size === "scalable" ? ["svg"] : ["png"]) out.push(path.join(base, theme, size, "apps", `${name}.${ext}`));
  for (const ext of ["png", "svg"]) out.push(path.join("/usr/share/pixmaps", `${name}.${ext}`));
  return out;
}

async function linuxIcon(app, deps) {
  if (!app.icon) return null;
  for (const candidate of linuxIconCandidates(app.icon, deps)) {
    const url = imageUrl(await readSmall(candidate));
    if (url) return url;
  }
  return null;
}

/** deps: { iconDir, platform, env, home, platformIcon(path) → PNG Buffer or null }. */
export async function iconFor(app, deps) {
  const mtime = await fs.stat(app.path).then((s) => Math.round(s.mtimeMs), () => null);
  if (mtime === null) return null;
  const cached = path.join(deps.iconDir, `${app.id}-${mtime}.txt`);
  const hit = await fs.readFile(cached, "utf8").catch(() => null);
  if (hit !== null) return hit || null;
  const url = deps.platform === "linux" && app.kind === "desktop" ? await linuxIcon(app, deps) : imageUrl(await deps.platformIcon(app.path).catch(() => null));
  // A miss is cached too (an empty file), so a tile with no icon asks the disk once per run.
  await fs.mkdir(deps.iconDir, { recursive: true });
  for (const old of (await fs.readdir(deps.iconDir).catch(() => [])).filter((f) => f.startsWith(`${app.id}-`))) await fs.rm(path.join(deps.iconDir, old), { force: true });
  await fs.writeFile(cached, url ?? "");
  return url;
}
