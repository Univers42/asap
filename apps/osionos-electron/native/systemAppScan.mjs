// Where this computer keeps its apps and what one listing folder holds (ruling apps-os AO112,
// AO118). Only the listing folders are read: their names on macOS and Windows, and on Linux the
// desktop entries in them. Nothing is executed and no bundle's insides are opened.

import { constants, promises as fs } from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";

export const ENTRY_MAX_BYTES = 64 * 1024;
const OPEN_FLAGS = constants.O_RDONLY | (constants.O_NONBLOCK ?? 0);
// Caveat: a deeper vendor folder (Start Menu/Vendor/Suite/Tools/x.lnk at depth 5) is not listed.
const DEPTH = { bundle: 2, desktop: 4, shortcut: 4, folder: 2 };

export const appId = (kind, key) => `${kind[0]}${createHash("sha1").update(`${kind}:${key}`).digest("hex").slice(0, 16)}`;

const unique = (list) => [...new Set(list.filter(Boolean))];

/** The folders an OS's own menu lists apps from, most binding first. */
// Flatpak's and Snap's exports, which a session's XDG_DATA_DIRS usually but not always names.
export const PACKAGE_SHARES = Object.freeze(["/var/lib/flatpak/exports/share", "/var/lib/snapd/desktop"]);

export function systemRoots({ platform, env, home, shares = PACKAGE_SHARES }) {
  if (platform === "darwin") return ["/Applications", "/System/Applications", path.join(home, "Applications")].map((dir) => ({ dir, kind: "bundle" }));
  if (platform === "win32") {
    const menus = [env.APPDATA, env.ProgramData].filter(Boolean).map((base) => path.join(base, "Microsoft", "Windows", "Start Menu", "Programs"));
    return menus.map((dir) => ({ dir, kind: "shortcut" }));
  }
  const dataHome = env.XDG_DATA_HOME || path.join(home, ".local", "share");
  const dataDirs = (env.XDG_DATA_DIRS || "/usr/local/share:/usr/share").split(":");
  const extra = [path.join(home, ".local", "share", "flatpak", "exports", "share"), ...shares];
  return unique([dataHome, ...dataDirs, ...extra].map((base) => base && path.join(base, "applications"))).map((dir) => ({ dir, kind: "desktop" }));
}

/** The desktops an entry's OnlyShowIn/NotShowIn is matched against. Electron sets
 *  XDG_CURRENT_DESKTOP to its own value and keeps the session's in ORIGINAL_ (AO116). */
export const currentDesktops = (env) => (env.ORIGINAL_XDG_CURRENT_DESKTOP || env.XDG_CURRENT_DESKTOP || "").split(":").filter(Boolean);

const listOf = (value) => (value || "").split(";").filter(Boolean);

function localized(fields, key, lang) {
  const base = (lang || "").split(".")[0].split("@")[0];
  const short = base.split("_")[0];
  return fields[`${key}[${base}]`] || fields[`${key}[${short}]`] || fields[key] || "";
}

// LP13: a flatpak program runs in its own pid namespace, so no launch record can name it.
const FLATPAK_RUN = /\bflatpak\s+run\b/u;
const FLATPAK_EXPORT = `${path.sep}flatpak${path.sep}exports${path.sep}`;

/** The [Desktop Entry] group of a .desktop file, or null when the menu would not show it. */
export function parseDesktopEntry(text, { lang = "", desktops = [] } = {}) {
  const fields = {};
  let inMain = false;
  for (const raw of text.split(/\r?\n/u)) {
    const line = raw.trim();
    if (line === "" || line.startsWith("#")) continue;
    if (line.startsWith("[")) {
      if (inMain) break;
      inMain = line === "[Desktop Entry]";
      continue;
    }
    const eq = line.indexOf("=");
    if (!inMain || eq < 1) continue;
    const key = line.slice(0, eq).trim();
    if (!(key in fields)) fields[key] = line.slice(eq + 1).trim();
  }
  if (fields.Type !== "Application" || fields.NoDisplay === "true" || fields.Hidden === "true") return null;
  if (desktops.length > 0) {
    if (fields.OnlyShowIn && !listOf(fields.OnlyShowIn).some((d) => desktops.includes(d))) return null;
    if (listOf(fields.NotShowIn).some((d) => desktops.includes(d))) return null;
  }
  const name = localized(fields, "Name", lang);
  return name ? {
    name, icon: fields.Icon || null, wmClass: wmClassOf(fields), classDeclared: Boolean(fields.StartupWMClass),
    terminal: fields.Terminal === "true", tryExec: fields.TryExec || null, flatpak: FLATPAK_RUN.test(fields.Exec || ""),
  } : null;
}

/** The class a started program's window should carry: StartupWMClass, else the basename of the
 *  program Exec starts, past an `env VAR=value` prefix. Caveat: a launcher script (`flatpak run`,
 *  a wrapper in /usr/bin) names itself, not the window it opens; null when Exec names nothing. */
export function wmClassOf(fields) {
  if (fields.StartupWMClass) return fields.StartupWMClass;
  const words = (fields.Exec || "").match(/"[^"]*"|\S+/gu) ?? [];
  let at = 0;
  if (words[at] === "env") for (at += 1; at < words.length && /^[A-Za-z_][A-Za-z0-9_]*=/u.test(words[at]); at += 1);
  const program = words[at]?.replace(/^"|"$/gu, "");
  return program && !program.startsWith("%") ? path.basename(program) : null;
}

async function readEntry(file) {
  let handle;
  try {
    handle = await fs.open(file, OPEN_FLAGS);
    const stat = await handle.stat();
    if (!stat.isFile() || stat.size > ENTRY_MAX_BYTES) return null;
    return await handle.readFile("utf8");
  } catch {
    return null;
  } finally {
    await handle?.close();
  }
}

const isExecutable = async (file, platform) => {
  if (platform === "win32") return /\.exe$/iu.test(file);
  try {
    const stat = await fs.stat(file);
    return stat.isFile() && (stat.mode & 0o111) !== 0;
  } catch {
    return false;
  }
};

const stem = (name) => name.replace(/\.(app|lnk|desktop|exe|appimage)$/iu, "");
const UNINSTALL = /^uninstall\b|\buninstall$/iu;

// What one name in a listing folder is, or null. masked: Linux desktop ids already decided by a
// folder above this one, hidden ones included (AO118).
async function entryOf({ kind, file, name, isDir, rel, context }) {
  const { platform, lang, desktops, masked } = context;
  const lower = name.toLowerCase();
  if ((kind === "bundle" || (kind === "folder" && platform === "darwin")) && isDir && lower.endsWith(".app")) {
    return { id: appId("bundle", file), name: stem(name), kind: "bundle", path: file };
  }
  if (isDir) return null;
  if ((kind === "desktop" || (kind === "folder" && platform === "linux")) && lower.endsWith(".desktop")) {
    const desktopId = rel.split(path.sep).join("-");
    if (masked.has(desktopId)) return null;
    masked.add(desktopId);
    const text = await readEntry(file);
    const entry = text && parseDesktopEntry(text, { lang, desktops });
    return entry && {
      id: appId("desktop", desktopId), name: entry.name, kind: "desktop", path: file, desktopId, icon: entry.icon, wmClass: entry.wmClass,
      classDeclared: entry.classDeclared, terminal: entry.terminal, tryExec: entry.tryExec, flatpak: entry.flatpak || file.includes(FLATPAK_EXPORT),
    };
  }
  if ((kind === "shortcut" || (kind === "folder" && platform === "win32")) && lower.endsWith(".lnk")) {
    return UNINSTALL.test(stem(name)) ? null : { id: appId("shortcut", file), name: stem(name), kind: "shortcut", path: file };
  }
  if (kind === "folder" && (await isExecutable(file, platform))) return { id: appId("program", file), name: stem(name), kind: "program", path: file };
  return null;
}

/** One listing folder: its apps, and the mtime of every folder read, which is what a later list
 *  compares to decide whether to read it again (AO113). An absent folder reads as empty. */
export async function scanRoot({ dir, kind }, context) {
  const dirs = {};
  const apps = [];
  const walk = async (folder, rel, depth) => {
    let stat;
    let names;
    try {
      stat = await fs.stat(folder);
      names = await fs.readdir(folder, { withFileTypes: true });
    } catch {
      dirs[folder] = null;
      return;
    }
    dirs[folder] = stat.mtimeMs;
    for (const dirent of names.sort((a, b) => (a.name < b.name ? -1 : 1))) {
      const file = path.join(folder, dirent.name);
      const childRel = rel ? path.join(rel, dirent.name) : dirent.name;
      // A link to a folder or an entry is followed, as the OS menu does.
      const isDir = dirent.isDirectory() || (dirent.isSymbolicLink() && (await fs.stat(file).then((s) => s.isDirectory(), () => false)));
      const app = await entryOf({ kind, file, name: dirent.name, isDir, rel: childRel, context });
      if (app) apps.push(app);
      else if (isDir && depth > 1 && !dirent.name.toLowerCase().endsWith(".app")) await walk(file, childRel, depth - 1);
    }
  };
  await walk(dir, "", DEPTH[kind]);
  return { dir, kind, dirs, apps };
}

/** True when a folder read for this root changed since: one stat per folder, no listing. */
export async function rootChanged(root) {
  for (const [folder, mtime] of Object.entries(root.dirs)) {
    const now = await fs.stat(folder).then((s) => s.mtimeMs, () => null);
    if (now !== mtime) return true;
  }
  return false;
}
