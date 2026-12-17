"use strict";
// The programs on this computer, on the Apps desktop's "On this computer" shelf (ruling apps-os
// AO109–AO120). The page names a program by the id main made, and adds one only through main's
// own dialog; every call is answered for the app's top frame only (C12, AO117).

const path = require("node:path");
const { pathToFileURL } = require("node:url");

const ID = /^[bdsp][0-9a-f]{16}$/u;
const OFF = Object.freeze({ ok: false, reason: "off" });
const UNKNOWN_APP = Object.freeze({ ok: false, reason: "unknown_app" });
const ENTRY_MAX = 4096;

// What the dialog offers per OS: a bundle on macOS, a shortcut or a program on Windows, any
// file on Linux (a program there has no extension); main checks what comes back.
const PROGRAM_FILTERS = {
  darwin: [{ name: "Applications", extensions: ["app"] }],
  win32: [{ name: "Programs and shortcuts", extensions: ["exe", "lnk"] }],
};

/** deps: { ipcMain, allowed(event), window(), dialog, app, nativeImage, nativeDir, stateDir,
 *  platform, env, home, opensAs }. opensAs: desktop-opens-as.js where app views can show a
 *  program inside, null where they cannot. */
async function startSystemApps({ ipcMain, allowed, window, dialog, app, nativeImage, nativeDir, stateDir, platform = process.platform, env = process.env, home, opensAs = null }) {
  const { createSystemApps } = await import(pathToFileURL(path.join(nativeDir, "systemApps.mjs")).href);
  const platformIcon = async (file) => {
    // macOS's thumbnail of a bundle is its icon at the asked size; Windows and Linux get the shell's.
    const image = platform === "darwin" ? await nativeImage.createThumbnailFromPath(file, { width: 64, height: 64 }).catch(() => null) : null;
    const fallback = image && !image.isEmpty() ? image : await app.getFileIcon(file, { size: "large" }).catch(() => null);
    return fallback && !fallback.isEmpty() ? fallback.toPNG() : null;
  };
  const apps = createSystemApps({
    file: path.join(stateDir, "system-apps.json"),
    cacheFile: path.join(stateDir, "system-apps-cache.json"),
    iconDir: path.join(stateDir, "system-app-icons"),
    platform, env, home, platformIcon,
  });
  // Each program the owner chose an address for carries opensAs (OR11); the glue reads nothing
  // before the owner's first choice.
  const shown = async (view) => (opensAs && view ? opensAs.decorate(view) : view);
  const send = async (message) => {
    const view = await shown(message);
    const win = window();
    if (win && !win.isDestroyed()) win.webContents.send("systemApps:changed", view);
  };
  const pick = async (properties, filters) => {
    const win = window();
    const result = await dialog.showOpenDialog(win && !win.isDestroyed() ? win : undefined, { properties, filters });
    return result.canceled || result.filePaths.length !== 1 ? null : result.filePaths[0];
  };
  // AO39: a program that leaves the shelf (on its own or with its folder) takes its address and
  // what it stored there along.
  const removed = async (entry) => {
    const listedIds = async () => (await apps.list()).apps.map((found) => found.id);
    const before = opensAs ? await listedIds() : [];
    const result = await apps.remove(entry);
    if (result.ok && opensAs) {
      const left = new Set(await listedIds());
      await Promise.all(before.filter((id) => !left.has(id)).map((id) => opensAs.forget(id)));
    }
    return result;
  };
  const after = async (pending) => {
    const result = await pending;
    if (result.ok) await send(await apps.list());
    return result;
  };

  ipcMain.handle("systemApps:list", async (event) => {
    if (!allowed(event)) return null;
    const view = await apps.list();
    // The cached list answers now; a folder that changed since is read again after (AO114).
    apps.refresh().then((fresh) => fresh && send(fresh)).catch((e) => console.error("[apps] system list:", e.message));
    return shown(view);
  });
  ipcMain.handle("systemApps:icon", (event, id) => (allowed(event) && typeof id === "string" && ID.test(id) ? apps.icon(id) : null));
  ipcMain.handle("systemApps:launch", (event, id) => (allowed(event) && typeof id === "string" && ID.test(id) ? apps.launch(id) : OFF));
  ipcMain.handle("systemApps:hide", (event, id, hidden) => (allowed(event) && typeof id === "string" && ID.test(id) ? after(apps.setHidden(id, hidden === true)) : OFF));
  ipcMain.handle("systemApps:add-program", async (event) => {
    if (!allowed(event)) return OFF;
    const chosen = await pick(["openFile"], PROGRAM_FILTERS[platform]);
    return chosen ? after(apps.addProgram(chosen)) : { ok: false, reason: "canceled" };
  });
  ipcMain.handle("systemApps:add-folder", async (event) => {
    if (!allowed(event)) return OFF;
    const chosen = await pick(["openDirectory"]);
    return chosen ? after(apps.addFolder(chosen)) : { ok: false, reason: "canceled" };
  });
  ipcMain.handle("systemApps:remove", (event, entry) => (allowed(event) && typeof entry === "string" && entry.length <= ENTRY_MAX ? after(removed(entry)) : OFF));
  // OR17: the page names a listed program; the address is typed in main's own box, never sent.
  ipcMain.handle("systemApps:chooseOpensAs", async (event, id) => {
    if (!opensAs || !allowed(event) || typeof id !== "string" || !ID.test(id)) return OFF;
    const listed = (await apps.list()).apps.find((found) => found.id === id);
    return listed ? after(opensAs.choose(id, listed.name)) : UNKNOWN_APP;
  });
  ipcMain.handle("systemApps:storageOf", (event, id) => (opensAs && allowed(event) && typeof id === "string" && ID.test(id) ? opensAs.storageOf(id) : OFF));
  return apps;
}

module.exports = { startSystemApps };
