"use strict";
// The program panes' main side (ruling PH1–PH12): where a program can be shown inside ASAP, the
// channels the page uses, and every way out that hands the programs back to the desktop. The X
// connection opens on the first ask, never at boot.

const path = require("node:path");
const { pathToFileURL } = require("node:url");
const { viewBounds } = require("./desktop-view-bounds");
const { isTabId } = require("./desktop-browser-tab-state");

const OFF = { ok: false, reason: "not_available" };
const MIN_SIZE = { width: 40, height: 40 };
const APP_ID_MAX = 64;
const isAppId = (id) => typeof id === "string" && id.length > 0 && id.length <= APP_ID_MAX;

// PH1: Linux, ASAP itself on X11, a local display. Electron names its own platform in the
// ozone-platform switch; with none, a Wayland socket in the environment means Wayland.
function unavailableReason({ platform, ozone, env, parseDisplay }) {
  if (platform !== "linux") return "not_linux";
  if (ozone === "wayland" || (!ozone && env.WAYLAND_DISPLAY)) return "wayland";
  return parseDisplay(env.DISPLAY) ? null : "no_display";
}

function createProgramViews({ window, systemApps, scaleOf, wire, panesModule, platform, ozone, env }) {
  let reason = unavailableReason({ platform, ozone, env, parseDisplay: wire.parseDisplay });
  let connecting = null;

  function connect() {
    const win = window();
    if (!win) return Promise.resolve(null);
    connecting ??= (async () => {
      const x11 = await wire.connectX11({ display: env.DISPLAY });
      const panes = panesModule.createProgramPanes({
        x11,
        host: win.getNativeWindowHandle().readUInt32LE(0),
        ownPid: process.pid,
        launch: (id) => systemApps.launch(id),
        windowClass: (id) => systemApps.windowClass(id),
        onState: (tabId, state) => { if (!win.isDestroyed()) win.webContents.send("programs:state", { tabId, state }); },
        scale: () => scaleOf(win),
      });
      // PH9: a reload or crash of the page, or the window closing, hands every program back.
      const releaseAll = () => void panes.releaseAll();
      win.webContents.on("render-process-gone", releaseAll);
      win.webContents.on("did-start-navigation", (details) => { if (details.isMainFrame && !details.isSameDocument) releaseAll(); });
      win.once("closed", () => { connecting = null; void panes.releaseAll().finally(() => x11.close()); });
      x11.onEvent((e) => { if (e.type === "closed") connecting = null; });
      return panes;
    })().catch((e) => {
      console.error("[programs] X11 connection:", e.message);
      reason = "x11_failed";
      connecting = null;
      return null;
    });
    return connecting;
  }
  const ready = () => (reason ? Promise.resolve(null) : connect());

  return {
    async available() {
      const panes = await ready();
      return panes ? { available: true } : { available: false, reason: reason ?? "no_window" };
    },
    async open(tabId, appId) {
      if (!isTabId(tabId) || !isAppId(appId)) return OFF;
      const panes = await ready();
      return panes ? panes.open(tabId, appId).catch((e) => ({ ok: false, reason: `x11_failed: ${e.message}` })) : OFF;
    },
    async place(tabId, rect) {
      const win = window();
      if (!isTabId(tabId) || !connecting || !win) return;
      const bounds = rect === null ? null : viewBounds(rect, win.webContents.getZoomFactor(), win.getContentBounds(), MIN_SIZE);
      const panes = await connecting;
      await panes?.place(tabId, bounds);
    },
    async close(tabId) {
      if (!isTabId(tabId) || !connecting) return { released: true };
      const panes = await connecting;
      return panes ? panes.close(tabId) : { released: true };
    },
    // PH5: a focused slot hands the keyboard to its program; never the reason to connect.
    async focus(tabId) {
      if (!isTabId(tabId) || !connecting) return false;
      const panes = await connecting;
      return panes ? panes.focus(tabId).catch(() => false) : false;
    },
    // Best effort on quit; the save-set covers what this misses.
    releaseAll: async () => (connecting ? (await connecting)?.releaseAll() : undefined),
  };
}

function registerProgramViewsIpc(ipcMain, views, allowed) {
  ipcMain.handle("programs:available", (event) => (allowed(event) ? views.available() : { available: false, reason: "refused" }));
  ipcMain.handle("programs:open", (event, tabId, appId) => (allowed(event) ? views.open(tabId, appId) : OFF));
  ipcMain.on("programs:place", (event, tabId, rect) => { if (allowed(event)) void views.place(tabId, rect); });
  ipcMain.handle("programs:close", (event, tabId) => (allowed(event) ? views.close(tabId) : { released: true }));
  ipcMain.handle("programs:focus", (event, tabId) => (allowed(event) ? views.focus(tabId) : false));
}

async function startProgramViews({ ipcMain, app, allowed, window, systemApps, nativeDir, screen, platform = process.platform, env = process.env }) {
  const load = (file) => import(pathToFileURL(path.join(nativeDir, file)).href);
  const views = createProgramViews({
    window,
    systemApps,
    scaleOf: (win) => screen.getDisplayMatching(win.getBounds()).scaleFactor,
    wire: await load("x11Wire.mjs"),
    panesModule: await load("programPanes.mjs"),
    platform,
    ozone: app.commandLine.getSwitchValue("ozone-platform"),
    env,
  });
  registerProgramViewsIpc(ipcMain, views, allowed);
  app.on("will-quit", () => void views.releaseAll());
  return views;
}

module.exports = { createProgramViews, registerProgramViewsIpc, startProgramViews, unavailableReason };
