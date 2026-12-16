// The remote-server window and the server chooser (groot ADR 0091 L14/L15).
// A remote profile's window has NO preload (no window controls, no terminal, no IPC), its own
// persist: partition (never given the app: protocol, so app://osionos and its /__baas relay
// do not exist there), webSecurity on, and the OS frame. The chooser saves a choice and relaunches.
const { app, BrowserWindow, ipcMain, session } = require("electron");
const path = require("node:path");
const { PRESETS, chooseProfile, partitionFor } = require("./desktop-profiles");
const { applyTailnetBypass } = require("./desktop-proxy");
const { guardWindowWidgets } = require("./desktop-widget-frames");

function createRemoteWindow(origin) {
  const win = new BrowserWindow({
    width: 1280, height: 832, minWidth: 960, minHeight: 600, show: false, autoHideMenuBar: true,
    backgroundColor: "#ffffff", icon: path.join(__dirname, "icon.png"),
    webPreferences: { partition: partitionFor(origin), contextIsolation: true, nodeIntegration: false, sandbox: true, spellcheck: true, webSecurity: true },
  });
  const home = `${origin}/`;
  // The server's page frames widgets as a browser would (it has no preload to say otherwise), so
  // its window gets the same guard as the app's own, before its first page (ruling apps-os AO77).
  guardWindowWidgets(win.webContents);
  win.once("ready-to-show", () => win.show());
  win.loadURL(home);
  win.webContents.on("render-process-gone", () => { try { win.loadURL(home); } catch { /* window gone */ } });
  return win;
}

// A remote profile at startup: the tailnet goes direct for its partition (beta and production
// are tailnet hosts), then its window; Ctrl/Cmd+Shift+R reloads that server's home.
async function startRemoteProfile(origin, shortcuts) {
  try { await applyTailnetBypass(session.fromPartition(partitionFor(origin)), origin); } catch (e) {
    console.error("[desktop] tailnet proxy exception not applied for the server profile:", e && e.message ? e.message : e);
  }
  const win = createRemoteWindow(origin);
  // OS-level recovery reaches the server even with a dead renderer while ASAP has focus.
  shortcuts.set("CommandOrControl+Shift+R", () => { if (!win.isDestroyed()) win.loadURL(`${origin}/`); });
  return win;
}

// Only the chooser's own top frame (a file: page) may list or choose.
function fromChooser(event, chooser) {
  return Boolean(chooser) && event.sender === chooser.webContents && event.senderFrame === event.sender.mainFrame
    && String(event.senderFrame.url).startsWith("file:");
}

// beforeRelaunch stops the local backend: app.exit skips before-quit.
function createServerChooser({ profilesFile, active, customOrigin, beforeRelaunch }) {
  let chooser = null;
  ipcMain.handle("profile:list", (event) => {
    if (!fromChooser(event, chooser)) throw new Error("not the server chooser");
    const presets = Object.entries(PRESETS).map(([name, p]) => ({ name, label: p.label, url: p.url }));
    return { active: active.name, presets, custom: customOrigin || "" };
  });
  ipcMain.handle("profile:choose", async (event, name, url) => {
    if (!fromChooser(event, chooser)) throw new Error("not the server chooser");
    chooseProfile(profilesFile, String(name), url == null ? undefined : String(url));
    await beforeRelaunch();
    app.relaunch();
    app.exit(0);
  });
  return function open() {
    if (chooser) { chooser.focus(); return; }
    chooser = new BrowserWindow({
      width: 460, height: 430, resizable: false, minimizable: false, maximizable: false, autoHideMenuBar: true, title: "Choose a server",
      webPreferences: { partition: "server-chooser", preload: path.join(__dirname, "chooser-preload.js"), contextIsolation: true, nodeIntegration: false, sandbox: true },
    });
    chooser.on("closed", () => { chooser = null; });
    chooser.loadFile(path.join(__dirname, "chooser.html"));
  };
}

module.exports = { createRemoteWindow, createServerChooser, startRemoteProfile };
