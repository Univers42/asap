// The programs on this computer (ruling apps-os AO109–AO120): the OS's own listing folders plus
// the owner's path (programs and folders added through main's dialog), cached on disk, re-checked
// by mtime on each list, and started by id only, with no argument and no shell.

import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { constants, promises as fs } from "node:fs";
import path from "node:path";
import { readJson, writeJson } from "./jsonStore.mjs";
import { appId, currentDesktops, rootChanged, scanRoot, systemRoots } from "./systemAppScan.mjs";
import { iconFor } from "./systemAppIcons.mjs";
import { LAUNCH_TOKEN, launchTick, recordLaunch } from "./launchRecord.mjs";

// 2: a desktop entry carries wmClass; 3: and tryExec; 4: and whether it runs flatpak; 5: and
// whether its class is declared and it runs in a terminal. An older cache is read again once.
const CACHE_VERSION = 5;
const PATH_EMPTY = Object.freeze({ folders: [], programs: [], hidden: [] });
const strings = (v) => Array.isArray(v) && v.every((x) => typeof x === "string");
const isPathFile = (d) => d && strings(d.folders) && strings(d.programs) && strings(d.hidden);
// Caveat: gio answers once the program is started, so this only bounds a launcher that hangs;
// a program that starts and then fails is not seen. It also bounds the wait for the launched
// process (QC1): a program that takes longer to exec is a handoff.
const LAUNCH_WAIT_MS = 5000;

/** The environment a started program gets (AO116): the session's, not the app's, plus this
 *  launch's record token when one is taken (QC1), never an inherited one. */
export function programEnv(env, platform, token = null) {
  const out = {};
  for (const [key, value] of Object.entries(env)) if (!key.startsWith("ELECTRON_") && key !== "NODE_OPTIONS") out[key] = value;
  if (platform === "linux" && env.ORIGINAL_XDG_CURRENT_DESKTOP) {
    out.XDG_CURRENT_DESKTOP = env.ORIGINAL_XDG_CURRENT_DESKTOP;
    delete out.ORIGINAL_XDG_CURRENT_DESKTOP;
  }
  delete out[LAUNCH_TOKEN];
  if (token) out[LAUNCH_TOKEN] = token;
  return out;
}

const onPath = async (command, env) => {
  for (const dir of (env.PATH || "").split(path.delimiter).filter(Boolean)) {
    const file = path.join(dir, command);
    if (await fs.access(file, constants.X_OK).then(() => true, () => false)) return file;
  }
  return null;
};

// freedesktop TryExec: a name is looked up on PATH, a path must be executable; a miss hides the
// entry. Checked on each list, never cached, so a program installed later shows at once.
const tryExecFound = async (tryExec, env) => !tryExec
  || (path.isAbsolute(tryExec) ? fs.access(tryExec, constants.X_OK).then(() => true, () => false) : (await onPath(tryExec, env)) !== null);

// runs(command, args, env): resolves to the exit code, or null when it is still running.
function runDetached(command, args, env) {
  return new Promise((resolve) => {
    const child = spawn(command, args, { detached: true, stdio: "ignore", env, cwd: env.HOME || env.USERPROFILE || undefined });
    const timer = setTimeout(() => { child.unref(); resolve(null); }, LAUNCH_WAIT_MS);
    child.once("error", () => { clearTimeout(timer); resolve(-1); });
    child.once("exit", (code) => { clearTimeout(timer); resolve(code); });
  });
}

// Why a program-tab launch takes no record (LP1, LP13), or null when it can: only gio sets the
// self-pid variable QC1 matches on, and a flatpak program runs in a pid namespace of its own.
const handoffOf = (app, command) => app.kind !== "desktop" ? "not_desktop"
  : app.flatpak ? "flatpak" : path.basename(command) !== "gio" ? "gtk_launch" : null;

/** deps: { file, cacheFile, iconDir, platform, env, home,
 *  platformIcon(path) → PNG bytes or null, run, shares, procDir and wait (tests) }. */
export function createSystemApps({ file, cacheFile, iconDir, platform, env, home, platformIcon, run = runDetached, shares, procDir, wait }) {
  const context = () => ({ platform, lang: env.LC_ALL || env.LC_MESSAGES || env.LANG || "", desktops: currentDesktops(env), masked: new Set() });
  const readPath = () => readJson(file, { isValid: isPathFile, empty: PATH_EMPTY, name: "system_apps" });
  const writePath = (data) => writeJson(file, data, { name: "system_apps" });
  let roots = null; // [{dir, kind, source, dirs, apps}]
  let checking = null;

  const wanted = () => {
    const own = readPath();
    return [...systemRoots({ platform, env, home, shares }).map((r) => ({ ...r, source: "system" })), ...own.folders.map((dir) => ({ dir, kind: "folder", source: "added" }))];
  };
  // Every root again, in order: a Linux entry masks the same id in a later folder (AO118).
  const scanAll = async () => {
    const ctx = context();
    const out = [];
    for (const root of wanted()) out.push({ ...(await scanRoot(root, ctx)), source: root.source });
    return out;
  };
  const save = () => writeJson(cacheFile, { v: CACHE_VERSION, platform, roots }, { name: "system_apps_cache" });
  const loadCache = () => {
    const cached = readJson(cacheFile, { isValid: (d) => d && d.v === CACHE_VERSION && d.platform === platform && Array.isArray(d.roots), empty: null, name: "system_apps_cache" });
    return cached?.roots ?? null;
  };
  const sameRoots = (a) => {
    const want = wanted();
    return a.length === want.length && a.every((r, i) => r.dir === want[i].dir && r.kind === want[i].kind);
  };

  const programs = async (own) => {
    const out = [];
    for (const program of own.programs) {
      const kind = program.toLowerCase().endsWith(".app") ? "bundle" : program.toLowerCase().endsWith(".lnk") ? "shortcut" : "program";
      const present = await fs.stat(program).then(() => true, () => false);
      out.push({ id: appId(kind, program), name: path.basename(program).replace(/\.(app|lnk|exe|desktop|appimage)$/iu, ""), kind, path: program, source: "added", missing: !present, program });
    }
    return out;
  };

  /** Every app the shelf shows, hidden ones marked, plus the folders searched. */
  const view = async () => {
    const own = readPath();
    const hidden = new Set(own.hidden);
    const seen = new Set();
    const apps = [];
    for (const app of [...(await programs(own)), ...roots.flatMap((r) => r.apps.map((a) => ({ ...a, source: r.source })))]) {
      if (seen.has(app.id) || !(await tryExecFound(app.tryExec, env))) continue;
      seen.add(app.id);
      apps.push({ id: app.id, name: app.name, kind: app.kind, source: app.source, hidden: hidden.has(app.id), missing: app.missing === true, removable: Boolean(app.program) });
    }
    apps.sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: "base" }));
    return { apps, folders: roots.map((r) => ({ dir: r.dir, source: r.source })), programs: own.programs };
  };

  // What starts an app: [command, args], or null when a desktop entry has no launcher here.
  const commandFor = async (app) => {
    if (app.kind === "bundle") return ["/usr/bin/open", ["-a", app.path]];
    if (app.kind === "desktop") {
      const gio = await onPath("gio", env);
      if (gio) return [gio, ["launch", app.path]];
      const gtk = await onPath("gtk-launch", env);
      return gtk && app.desktopId ? [gtk, [app.desktopId]] : null;
    }
    // Explorer opens a shortcut as the Start Menu does: its target with its own arguments. WB6
    // keeps the shell module's open-a-path call out of the desktop app.
    if (platform === "win32" && app.kind === "shortcut") return [path.join(env.SystemRoot || env.windir || "C:\\Windows", "explorer.exe"), [app.path]];
    return [app.path, []];
  };

  const byId = async (id) => {
    const own = readPath();
    return (await programs(own)).find((a) => a.id === id) ?? roots?.flatMap((r) => r.apps).find((a) => a.id === id) ?? null;
  };

  return {
    /** The cached list at once; refresh(onChange) then re-checks it (AO113, AO114). */
    async list() {
      if (!roots) roots = loadCache();
      if (!roots || !sameRoots(roots)) {
        roots = await scanAll();
        save();
      }
      return view();
    },
    /** Re-checks every folder's mtime; resolves to the new view when anything changed, else null. */
    refresh() {
      checking ??= (async () => {
        try {
          if (!roots) return null;
          let changed = !sameRoots(roots);
          for (const root of roots) if (!changed && (await rootChanged(root))) changed = true;
          if (!changed) return null;
          roots = await scanAll();
          save();
          return view();
        } finally {
          checking = null;
        }
      })();
      return checking;
    },
    /** Starts an app by id. With `record` (a program tab, main only) it also answers the
     *  launched-pid record (QC1) or why there is none: `{ok, record}` or `{ok, handoff}`. */
    async launch(id, { record = false } = {}) {
      const app = await byId(id);
      if (!app || app.missing) return { ok: false, reason: "gone" };
      const [command, args] = (await commandFor(app)) ?? [];
      if (!command) return { ok: false, reason: "no_launcher" };
      const handoff = record ? handoffOf(app, command) : null;
      const token = record && !handoff ? randomUUID() : null;
      const after = token ? await launchTick(procDir) : null;
      const code = await run(command, args, programEnv(env, platform, token));
      if (code !== null && code !== 0) return { ok: false, reason: "launch_failed" };
      if (!token) return handoff ? { ok: true, handoff } : { ok: true };
      return { ok: true, ...(await recordLaunch({ id: app.id, name: app.name, token, after, procDir, waitMs: LAUNCH_WAIT_MS, wait })) };
    },
    /** Main only, never sent to the page: the window class a started program's window should
     *  carry (a Linux desktop entry's), null for any other kind or an unknown id. */
    async windowClass(id) {
      const app = await byId(id);
      return app?.kind === "desktop" ? app.wmClass ?? null : null;
    },
    /** Main only, never sent to the page: what a started program's window is matched by (LP7,
     *  LP11): a Linux desktop entry's class, whether the entry declared it (StartupWMClass) or it is
     *  guessed from Exec, and whether the entry runs in a terminal; null for any other kind or an
     *  unknown id. */
    async windowMatch(id) {
      const app = await byId(id);
      return app?.kind === "desktop" ? { cls: app.wmClass ?? null, declared: app.classDeclared === true, terminal: app.terminal === true } : null;
    },
    /** Main only, never sent to the page: a macOS bundle's folder, which the docking backend
     *  needs to tell the launched process from others (S10 QC5); null for any other kind. */
    async bundlePath(id) {
      const app = await byId(id);
      return app?.kind === "bundle" && !app.missing ? app.path : null;
    },
    async icon(id) {
      const app = await byId(id);
      return app ? iconFor(app, { iconDir, platform, env, home, platformIcon, shares }) : null;
    },
    /** chosen: a path main's own dialog returned (AO111). */
    async addProgram(chosen) {
      const own = readPath();
      if (!own.programs.includes(chosen)) writePath({ ...own, programs: [...own.programs, chosen] });
      return { ok: true };
    },
    async addFolder(chosen) {
      const own = readPath();
      if (!own.folders.includes(chosen)) writePath({ ...own, folders: [...own.folders, chosen] });
      roots = await scanAll();
      save();
      return { ok: true };
    },
    /** Takes an added program (by its id) or folder off the owner's path; an exact match or nothing. */
    async remove(entry) {
      const own = readPath();
      // An added program is named by its id; an added folder by the folder as stored.
      const program = (await programs(own)).find((a) => a.id === entry);
      if (program) entry = program.program;
      const next = { ...own, programs: own.programs.filter((p) => p !== entry), folders: own.folders.filter((f) => f !== entry) };
      if (next.programs.length === own.programs.length && next.folders.length === own.folders.length) return { ok: false, reason: "unknown" };
      writePath(next);
      if (next.folders.length !== own.folders.length) {
        roots = await scanAll();
        save();
      }
      return { ok: true };
    },
    async setHidden(id, hidden) {
      const own = readPath();
      const rest = own.hidden.filter((h) => h !== id);
      writePath({ ...own, hidden: hidden ? [...rest, id] : rest });
      return { ok: true };
    },
    view: () => (roots ? view() : null),
  };
}
