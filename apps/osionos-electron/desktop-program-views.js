"use strict";
// The program panes' main side (ruling PH1–PH12): where a program can be shown inside ASAP, the
// channels the page uses, and every way out that hands the programs back to the desktop. The X
// modules load and the X connection opens on the first ask after the owner turned it on, never at
// boot (ZF-12).

const fs = require("node:fs");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const { configOf, flagOf } = require("./desktop-git");
const { createConfirms } = require("./desktop-confirms");
const { readOwnerFile, replaceOwnerFile, discardTemp } = require("./desktop-owner-file");
const { viewBounds } = require("./desktop-view-bounds");
const { isTabId } = require("./desktop-browser-tab-state");

const OFF = { ok: false, reason: "not_available" };
const MIN_SIZE = { width: 40, height: 40 };
const APP_ID_MAX = 64;
const isAppId = (id) => typeof id === "string" && id.length > 0 && id.length <= APP_ID_MAX;
const MEASURED_WMS = new Set(["KWin"]);
// Caveat: a larger file at the path reads as no choice, so programs stay off until the box is answered again.
const MAX_OPT_IN_BYTES = 64;

// PP16: Even a measured desktop needs the owner's opt-in. The environment is the developer's
// override, then the owner's own choice, then the shipped config.
function chosenOptIn(optInFile) {
  const { on } = (optInFile && readOwnerFile(optInFile, fs, MAX_OPT_IN_BYTES)) || {};
  return typeof on === "boolean" ? on : undefined;
}
const wantsProgramPanes = (env, configFile, optInFile) =>
  flagOf(env.ASAP_PROGRAM_PANES, chosenOptIn(optInFile) ?? configOf(configFile).programPanes, false);

function saveOptIn(optInFile, on) {
  const paths = { file: optInFile, temp: `${optInFile}.${process.pid}.tmp` };
  try {
    fs.mkdirSync(path.dirname(optInFile), { recursive: true });
    replaceOwnerFile(paths, { on }, fs);
    return true;
  } catch (e) {
    discardTemp(paths.temp, fs);
    console.error("[programs] opt-in:", e.message);
    return false;
  }
}

// PP12: Forcing Electron onto X11 cannot turn a Wayland session into a native X11 session. A session
// that can never hold a program is named before "off", so the page never offers a switch for it.
function sessionReason({ platform, ozone, env }) {
  if (platform !== "linux") return "not_linux";
  if (env.WAYLAND_DISPLAY !== undefined || ozone === "wayland") return "wayland";
  return env.XDG_SESSION_TYPE === "x11" ? null : "not_x11_session";
}

const unavailableReason = (options) => sessionReason(options) ?? (options.parseDisplay(options.env.DISPLAY) ? null : "no_display");

// PP12: KWin defaults to ClickToFocus when the owner has no override in [Windows].
function usesClickToFocus(env) {
  const dir = env.XDG_CONFIG_HOME || (env.HOME && path.join(env.HOME, ".config"));
  if (!dir) return true;
  let contents;
  try {
    contents = fs.readFileSync(path.join(dir, "kwinrc"), "utf8");
  } catch (e) {
    return e.code === "ENOENT";
  }
  let windows = false;
  let policy = "ClickToFocus";
  for (const line of contents.split(/\r?\n/)) {
    if (line.trimStart().startsWith("[")) windows = line.trim() === "[Windows]";
    const setting = windows && line.match(/^\s*FocusPolicy\s*=(.*)$/);
    if (setting) policy = setting[1].trim();
  }
  return policy === "ClickToFocus";
}

async function managerRefusal(panesModule, x11, env) {
  const name = await panesModule.readWindowManager(x11);
  if (name === null) return "no_wm";
  if (!MEASURED_WMS.has(name)) return "wm_not_measured";
  return usesClickToFocus(env) ? null : "focus_policy_not_measured";
}

function createPanes({ panesModule, systemApps, scaleOf }, win, x11) {
  return panesModule.createProgramPanes({
    x11,
    host: win.getNativeWindowHandle().readUInt32LE(0),
    ownPid: process.pid,
    launch: (id) => systemApps.launch(id),
    windowClass: (id) => systemApps.windowClass(id),
    onState: (tabId, state) => { if (!win.isDestroyed()) win.webContents.send("programs:state", { tabId, state }); },
    scale: () => scaleOf(win),
  });
}

// PP11: X errors can include socket paths and window handles that must stay in main.
function x11Failure(e) {
  console.error("[programs] X11:", e.message);
  return { ok: false, reason: "x11_failed" };
}

// PP3: Window listeners outlive a dropped connection and must release only the current panes.
function watchWindow(win, current) {
  const releaseAll = () => void current()?.panes?.releaseAll().catch(x11Failure);
  win.webContents.on("render-process-gone", releaseAll);
  win.webContents.on("did-start-navigation", (details) => { if (details.isMainFrame && !details.isSameDocument) releaseAll(); });
  win.once("closed", () => {
    const session = current();
    if (session) session.closing = session.releaseAll().catch(x11Failure).finally(session.disconnect);
  });
}

async function connect(options, session, current) {
  const { wire, panesModule, env } = options;
  try {
    session.x11 = await wire.connectX11({ display: env.DISPLAY });
    if (current() !== session) return { reason: "no_window" };
    session.x11.onEvent((e) => { if (e.type === "closed") session.forget(); });
    const refusal = await managerRefusal(panesModule, session.x11, env);
    if (refusal) return { reason: refusal };
    if (current() !== session || session.closing) return { reason: "no_window" };
    session.panes = createPanes(options, session.win, session.x11);
    return session;
  } catch (e) {
    return x11Failure(e);
  } finally {
    // PP3, PP12: A refused or failed attempt owns no panes and must leave the next ask free to retry.
    if (!session.panes) session.disconnect();
  }
}

// The owner's choice is read on every ask, so the box takes effect without a restart.
async function loadedFor(options) {
  const { env, configFile, optInFile, modules } = options;
  const reason = sessionReason(options) ?? (wantsProgramPanes(env, configFile, optInFile) ? null : "off");
  if (reason) return { reason };
  let loaded;
  try {
    loaded = await modules();
  } catch (e) {
    return x11Failure(e);
  }
  return loaded.wire.parseDisplay(env.DISPLAY) ? { loaded } : { reason: "no_display" };
}

function programConnection(options) {
  const watched = new WeakSet();
  let current = null;

  async function ready() {
    const { loaded, reason } = await loadedFor(options);
    if (!loaded) return { reason };
    const win = options.window();
    if (!win) return { reason: "no_window" };
    if (current?.win === win) return current.ready;
    if (!watched.has(win)) {
      watched.add(win);
      watchWindow(win, () => current?.win === win ? current : null);
    }
    const session = { win };
    current = session;
    session.forget = () => { if (current === session) current = null; };
    session.disconnect = () => {
      session.forget();
      const { x11 } = session;
      session.x11 = null;
      x11?.close();
    };
    session.releaseAll = async () => (await session.ready).panes?.releaseAll();
    session.ready = connect({ ...options, ...loaded }, session, () => current);
    return session.ready;
  }
  return { ready, current: () => current };
}

async function paneReply(action) {
  try {
    return await action();
  } catch (e) {
    return x11Failure(e);
  }
}

// PP16: The box is main's own, so a page cannot turn programs on. Turning them off hands every
// program back and closes X, the same way out as a closed window.
async function chooseOptIn(options, views) {
  const { env, configFile, optInFile, confirmOptIn } = options;
  const reason = sessionReason(options);
  if (reason) return { ok: false, reason };
  const saved = Boolean(optInFile) && saveOptIn(optInFile, await confirmOptIn());
  const on = wantsProgramPanes(env, configFile, optInFile);
  if (!on) {
    try {
      await views.releaseAll();
    } catch (e) {
      x11Failure(e);
    }
    views.disconnect();
  }
  return saved ? { ok: true, on } : { ok: false, reason: "not_saved", on };
}

function createProgramViews(options) {
  const { ready, current } = programConnection(options);
  let asking = null;
  const views = {
    async available() {
      const { panes, reason } = await ready();
      return panes ? { available: true } : { available: false, reason };
    },
    async open(tabId, appId) {
      if (!isTabId(tabId) || !isAppId(appId)) return OFF;
      const { panes } = await ready();
      return panes ? paneReply(() => panes.open(tabId, appId)) : OFF;
    },
    async place(tabId, rect) {
      const win = options.window();
      if (!isTabId(tabId) || !current() || !win) return;
      // PP11: viewBounds hides the program when the page supplies invalid geometry.
      const bounds = rect === null ? null : viewBounds(rect, win.webContents.getZoomFactor(), win.getContentBounds(), MIN_SIZE);
      const { panes } = await current().ready;
      await panes?.place(tabId, bounds);
    },
    async close(tabId) {
      if (!isTabId(tabId) || !current()) return { released: true };
      const { panes } = await current().ready;
      return panes ? paneReply(() => panes.close(tabId)) : { released: true };
    },
    // PP3: Electron can close the window before will-quit, while release is still pending.
    releaseAll: () => current()?.closing ?? current()?.releaseAll(),
    holding: () => Boolean(current()?.panes?.held().length),
    disconnect: () => current()?.disconnect(),
    // Two clicks before the first answer share one box and one answer.
    chooseOptIn: () => asking ??= chooseOptIn(options, views).finally(() => { asking = null; }),
  };
  return views;
}

// PP7h: Pane placement and lifetime are the only controls exposed to the page.
function registerProgramViewsIpc(ipcMain, views, allowed) {
  ipcMain.handle("programs:available", (event) => (allowed(event) ? views.available() : { available: false, reason: "refused" }));
  ipcMain.handle("programs:open", (event, tabId, appId) => (allowed(event) ? views.open(tabId, appId) : OFF));
  ipcMain.on("programs:place", (event, tabId, rect) => { if (allowed(event)) void views.place(tabId, rect); });
  ipcMain.handle("programs:close", (event, tabId) => (allowed(event) ? views.close(tabId) : { released: true }));
  ipcMain.handle("programs:chooseOptIn", (event) => (allowed(event) ? views.chooseOptIn() : { ok: false, reason: "refused" }));
}

function releaseOnQuit(app, views, quitBoundMs) {
  let quitting = false;
  app.on("will-quit", async (event) => {
    // Nothing held, nothing to wait for: a second quit would run every other will-quit handler twice.
    if (quitting || !views.holding()) return;
    quitting = true;
    event.preventDefault();
    // Caveat: PP3 leaves slow releases to the X save-set when the server stalls past the bound.
    let timer;
    const timeout = new Promise((resolve) => { timer = setTimeout(resolve, quitBoundMs); });
    try {
      await Promise.race([views.releaseAll(), timeout]);
    } catch (e) {
      x11Failure(e);
    } finally {
      clearTimeout(timer);
      views.disconnect();
      app.quit();
    }
  });
}

// ZF-12: Neither X module is imported until the first ask after the owner turned programs on.
function nativeModules(nativeDir) {
  const load = (file) => import(pathToFileURL(path.join(nativeDir, file)).href);
  // Caveat: a failed import stays failed until ASAP restarts; every ask then answers x11_failed.
  let loading = null;
  return () => loading ??= Promise.all([load("x11Wire.mjs"), load("programPanes.mjs")])
    .then(([wire, panesModule]) => ({ wire, panesModule }));
}

function startProgramViews({ ipcMain, app, allowed, window, dialog, systemApps, nativeDir, screen, configFile, optInFile, modules,
  platform = process.platform, env = process.env, quitBoundMs = 2000 }) {
  const views = createProgramViews({
    window,
    systemApps,
    scaleOf: (win) => screen.getDisplayMatching(win.getBounds()).scaleFactor,
    modules: modules ?? nativeModules(nativeDir),
    confirmOptIn: createConfirms({ dialog, window }).confirmProgramPanes,
    platform,
    ozone: app.commandLine.getSwitchValue("ozone-platform"),
    env,
    configFile,
    optInFile,
  });
  registerProgramViewsIpc(ipcMain, views, allowed);
  releaseOnQuit(app, views, quitBoundMs);
  return views;
}

module.exports = { createProgramViews, registerProgramViewsIpc, startProgramViews, unavailableReason, wantsProgramPanes };
