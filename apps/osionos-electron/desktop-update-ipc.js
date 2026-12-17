"use strict";
// Wires the updater (desktop-update.js) into the files edition: two IPC calls the app's own top
// frame may make (C12, ruling UP9), the native confirm box every install waits for (UP3), and the
// clean-up of what an earlier update left behind.
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const crypto = require("node:crypto");
const { spawn, execFile } = require("node:child_process");
const { promisify } = require("node:util");
const { createUpdater, installOf, BY_HAND } = require("./desktop-update");
const { askOwner } = require("./desktop-confirms");
const { signedDigests } = require("./desktop-update-attestation");
const installs = require("./desktop-update-install");

const REFUSED = { supported: false, ok: false, error: "Only the ASAP Local window can update the app." };

function registerUpdateIpc(ipcMain, { allowed, updater }) {
  ipcMain.handle("update:check", (event) => (allowed(event) ? updater.check() : REFUSED));
  ipcMain.handle("update:install", (event, version) => (allowed(event) ? updater.install(String(version)) : REFUSED));
}

// What the box adds for the prompts that follow it (ruling UP4 d, asap#293).
const NEXT_PROMPT = {
  deb: "Your system then asks for your password in a box titled \u201cInstall untrusted local file\u201d: that box is this update.",
  "mac-zip": "When the new version starts, macOS may ask again whether osionos may use its keychain item: choose Always Allow.",
};

// The app's own box (desktop-confirms.js): Cancel first, the default and the Escape answer.
function confirmBox(dialog, window) {
  return (state) => {
    const win = window();
    return askOwner(dialog, win && !win.isDestroyed() ? [win] : [], {
      buttons: ["Cancel", "Update and restart"], title: "Update ASAP Local",
      message: `Update ASAP Local to ${state.latest}?`,
      detail: [`You have ${state.current}. ASAP Local downloads ${state.latest} from GitHub, checks that its release workflow built it, installs it and restarts.`, NEXT_PROMPT[state.kind]].filter(Boolean).join("\n\n"),
    });
  };
}

// The copy that runs again when an install failed on the way out: the same one as before.
const sameCopy = (target) => ({ execPath: target.launcher || target.target });

// Asks the app to quit and runs finish() only once it really is quitting (will-quit: every window
// closed, the before-quit holds done), then restarts and exits. A page that refuses to unload
// (unsaved changes) cancels Electron's quit without a word: will-prevent-unload says so first,
// and the answer is { blocked: true } with nothing installed.
// Caveat: a quit cancelled any other way, or held past waitMs, also reads as blocked; the app then
// keeps running unchanged while its windows may already be closed.
function quitThen({ app, window, dialog, waitMs = 120_000 }) {
  return (finish, target) => new Promise((resolve) => {
    const win = window();
    const contents = win && !win.isDestroyed() ? win.webContents : null;
    let settled = false;
    const settle = () => {
      settled = true;
      clearTimeout(timer);
      app.removeListener("will-quit", onQuit);
      if (contents) contents.removeListener("will-prevent-unload", onBlocked);
    };
    const onBlocked = () => { if (!settled) { settle(); resolve({ blocked: true }); } };
    const onQuit = async (event) => {
      if (settled) return;
      settle();
      event.preventDefault();
      let restart;
      try {
        restart = await finish();
      } catch (e) {
        dialog.showErrorBox("ASAP Local was not updated", `${e && e.message ? e.message : e}\n\n${BY_HAND[process.platform] || ""}`);
        restart = { restart: "relaunch", ...sameCopy(target) };
      }
      if (restart.restart === "relaunch") app.relaunch(restart.execPath ? { execPath: restart.execPath, args: [] } : undefined);
      app.exit(0);
    };
    const timer = setTimeout(onBlocked, waitMs);
    if (contents) contents.on("will-prevent-unload", onBlocked);
    app.on("will-quit", onQuit);
    app.quit();
  });
}

function findCommand(name, envPath = process.env.PATH || "") {
  for (const dir of envPath.split(path.delimiter).filter(Boolean)) {
    const candidate = path.join(dir, name);
    try { fs.accessSync(candidate, fs.constants.X_OK); return candidate; } catch { /* next */ }
  }
  return null;
}

const probe = {
  canWrite: (dir) => { try { fs.accessSync(dir, fs.constants.W_OK); return true; } catch { return false; } },
  isOwnFile: (file) => { try { const s = fs.statSync(file); return s.isFile() && s.uid === process.getuid(); } catch { return false; } },
  findCommand,
};

// What an earlier update left: the Windows setup's folder, a staged or previous macOS bundle, an
// AppImage copy that never got renamed. Each name is one this module made.
async function clearLeftovers(target) {
  const remove = (p) => fs.promises.rm(p, { recursive: true, force: true }).catch(() => {});
  const under = async (dir, keep) => (await fs.promises.readdir(dir).catch(() => [])).filter(keep).map((n) => path.join(dir, n));
  const stale = await under(os.tmpdir(), (n) => n.startsWith("asap-update-"));
  if (target.kind === "mac-zip") {
    stale.push(...await under(path.dirname(target.bundle), (n) => n === ".osionos.app.previous" || n.startsWith(".osionos-update-")));
  }
  if (target.kind === "appimage") stale.push(...await under(path.dirname(target.target), (n) => n.startsWith(".osionos-update-")));
  await Promise.all(stale.map(remove));
}

function startUpdates({ app, ipcMain, net, dialog, allowed, window }) {
  const platform = { platform: process.platform, arch: process.arch, execPath: process.execPath, env: process.env, windowsStore: Boolean(process.windowsStore), packaged: app.isPackaged };
  const run = promisify(execFile);
  const tools = { fs, path, crypto, spawn, execFile: run, pid: process.pid };
  const installers = {
    nsis: (o) => installs.installNsis({ ...tools, ...o }),
    "mac-zip": (o) => installs.installMacZip({ ...tools, ...o }),
    appimage: (o) => installs.installAppImage({ ...tools, ...o }),
    deb: (o) => installs.installDeb({ ...tools, ...o }),
  };
  const updater = createUpdater({
    platform, version: app.getVersion(), fetch: (url, init) => net.fetch(url, init), fs, os, path, crypto, probe, verify: signedDigests, installers,
    confirm: confirmBox(dialog, window),
    progress: (p) => { const win = window(); if (win && !win.isDestroyed()) win.webContents.send("update:progress", p); },
    quitThen: quitThen({ app, window, dialog }),
  });
  registerUpdateIpc(ipcMain, { allowed, updater });
  const target = installOf(platform, path, probe);
  if (!target.reason) clearLeftovers(target).catch((e) => console.error("[update] leftovers:", e.message));
  return updater;
}

module.exports = { REFUSED, registerUpdateIpc, confirmBox, quitThen, findCommand, clearLeftovers, startUpdates };
