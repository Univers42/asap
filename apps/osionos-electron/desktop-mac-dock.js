"use strict";
// The macOS docking main side (devil ruling S10): the same page channels the Linux panes answer,
// over native/macDock.mjs. Nothing of the helper is imported or spawned until the owner turned
// docking on in main's own box (MD1, ZF-12), and the Accessibility prompt is shown only by that
// box's Turn on (MD1, MD21).

const path = require("node:path");
const { spawn } = require("node:child_process");
const { pathToFileURL } = require("node:url");
const { isMacAdmitted, wantsMacDock, saveOptIn } = require("./desktop-program-gate");
const { flagOf } = require("./desktop-git");
const { viewBounds } = require("./desktop-view-bounds");
const { isTabId } = require("./desktop-browser-tab-state");

const OFF = { ok: false, reason: "not_available" };
const MIN_SIZE = { width: 40, height: 40 };
const APP_ID_MAX = 64;
const isAppId = (id) => typeof id === "string" && id.length > 0 && id.length <= APP_ID_MAX;

// osascript cannot read a script inside app.asar; the packaged helper is unpacked beside it.
// A macOS path is POSIX whatever host runs the tests (path.join gave backslashes on Windows CI).
const helperPathOf = (nativeDir) => path.posix.join(nativeDir, "macDockHelper.js").replace("app.asar/", "app.asar.unpacked/");

function macModules(nativeDir) {
  const load = (file) => import(pathToFileURL(path.join(nativeDir, file)).href);
  // Caveat: a failed import stays failed until ASAP restarts; every ask then answers helper_off.
  let loading = null;
  return () => loading ??= Promise.all([load("macDock.mjs"), load("macDockClient.mjs"), load("macLaunchRecord.mjs"), load("macDockRefusal.mjs")])
    .then(([dock, client, records, refusal]) => ({ ...dock, ...client, ...records, ...refusal, helperPath: helperPathOf(nativeDir) }));
}

// The window ASAP's programs sit over: its CGWindow number (from Electron's media source id
// "window:<n>:0"), outer frame, and the one ordering call Electron has (MD3).
function hostOf(win) {
  return {
    number: () => Number(win.getMediaSourceId().split(":")[1]),
    bounds: () => win.getBounds(),
    moveAbove: (id) => win.moveAbove(id),
  };
}

function buildDock(options, win, loaded, onOff) {
  const { systemApps, screen, log } = options;
  let dock = null;
  const client = loaded.createMacDockClient({ spawn: options.spawn ?? spawn, helperPath: loaded.helperPath, onDeath: (reason) => void dock?.helperDied(reason) });
  const wait = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });
  dock = loaded.createMacDock({
    client,
    records: loaded.createLaunchRecords({ wait }),
    launch: (id) => systemApps.launch(id),
    bundlePath: (id) => systemApps.bundlePath(id),
    host: hostOf(win),
    refusal: async () => loaded.dockRefusal({
      fullScreen: win.isFullScreen(),
      bounds: win.getBounds(),
      displays: screen.getAllDisplays().map((display) => display.bounds),
      stageManager: await loaded.readStageManager(),
    }),
    onState: (tabId, state, extra) => { if (!win.isDestroyed()) win.webContents.send("programs:state", { tabId, state, ...extra }); },
    // LB16 option 3a ships dark: only this env flag turns the follow lead on, never the config file.
    extrapolate: flagOf(options.env.ASAP_MAC_DOCK_EXTRAPOLATE, undefined, false),
    log,
    wait,
    onOff,
  });
  return { dock, client };
}

// Every way the host changes reaches the dock; a closed, crashed or navigated page hands every
// program back (PP3's ways out, the same as Linux). MD5: the settle triggers are main's own events
// (focus, app activation, a press on the window); nothing the page says starts one.
function watchHost(win, session, app) {
  const on = (emitter, name, fn) => emitter.on(name, (...args) => { if (session.dock) void fn(...args); });
  on(win, "focus", () => session.dock.hostActive());
  on(win, "blur", () => session.dock.hostInactive());
  for (const moved of ["move", "resize"]) on(win, moved, () => session.dock.hostMoved());
  const activated = () => { if (session.dock) void session.dock.hostActive(); };
  app?.on("did-become-active", activated);
  on(win.webContents, "input-event", (_event, input) => { if (input.type === "mouseDown" || input.type === "mouseUp") return session.dock.hostActive(); });
  for (const away of ["minimize", "hide"]) on(win, away, () => session.dock.hostAway());
  for (const back of ["restore", "show"]) on(win, back, () => session.dock.hostBack());
  on(win.webContents, "render-process-gone", () => session.dock.releaseAll());
  on(win.webContents, "did-start-navigation", (details) => { if (details.isMainFrame && !details.isSameDocument) return session.dock.releaseAll(); });
  win.once("closed", () => {
    app?.removeListener("did-become-active", activated);
    const { dock, client } = session;
    session.closing = dock ? dock.releaseAll().finally(() => client.close()) : null;
  });
}

function createMacViews(options) {
  const { env, configFile, optInFile } = options;
  let session = null;
  let asking = null;
  let toldOff = false;
  // MD25: a dock that turned itself off says so once, in main's box; programs keep running.
  const tellOff = () => { if (toldOff) return undefined; toldOff = true; return options.tellDockOff?.(); };

  async function ready() {
    if (!wantsMacDock(env, configFile, optInFile)) return { reason: "off" };
    const win = options.window();
    if (!win) return { reason: "no_window" };
    if (session?.win === win) return session;
    let loaded;
    try {
      loaded = await options.modules();
    } catch (e) {
      options.log(`[programs] macOS: ${e.message}`);
      return { reason: "helper_off" };
    }
    if (session?.win === win) return session;
    session = { win, ...buildDock(options, win, loaded, tellOff) };
    watchHost(win, session, options.app);
    return session;
  }

  // MD21: an "on" switch the system no longer trusts says so; only the box prompts (MD1).
  async function trusted(client, prompt = false) {
    try {
      return (await client.request("trust", [prompt ? "prompt" : "check"])).trusted === true;
    } catch {
      return false;
    }
  }

  // Ready, trusted and not given up on; the helper ends again when nothing is docked.
  async function usable() {
    const got = await ready();
    const { dock, client } = got;
    if (!dock) return got;
    if (dock.isOff()) return { reason: "helper_off" };
    if (!(await trusted(client))) {
      if (!dock.holding()) client.close();
      return { reason: "not_trusted" };
    }
    return got;
  }

  // MD1: Turn on prompts for Accessibility at most once; Turn off puts every program back.
  async function chooseOptIn() {
    if (!isMacAdmitted(env, configFile)) return { ok: false, reason: "not_admitted" };
    const was = wantsMacDock(env, configFile, optInFile);
    const current = was ? await ready() : null;
    const isTrusted = current?.client ? await trusted(current.client) : false;
    const answer = await options.confirmOptIn({ on: was, trusted: isTrusted });
    const saved = Boolean(optInFile) && saveOptIn(optInFile, answer);
    const on = wantsMacDock(env, configFile, optInFile);
    const after = on ? await ready() : session;
    if (on && !was && after.client && !(await trusted(after.client))) await trusted(after.client, true);
    if (after?.client && !after.dock.holding()) after.client.close();
    if (!on) await views.releaseAll();
    return saved ? { ok: true, on } : { ok: false, reason: "not_saved", on };
  }

  const views = {
    async available() {
      const { dock, client, reason } = await usable();
      if (dock && !dock.holding()) client.close();
      return dock ? { available: true } : { available: false, reason };
    },
    async open(tabId, appId) {
      if (!isTabId(tabId) || !isAppId(appId)) return OFF;
      const { dock, reason } = await usable();
      return dock ? dock.open(tabId, appId) : { ok: false, reason: reason === "off" ? "not_available" : reason };
    },
    // Mac bounds are top-left points; Electron's content origin plus the view rect is the screen frame.
    async place(tabId, rect) {
      const win = options.window();
      if (!isTabId(tabId) || !session?.dock || session.win !== win || !win) return;
      const bounds = rect === null ? null : viewBounds(rect, win.webContents.getZoomFactor(), win.getContentBounds(), MIN_SIZE);
      const content = win.getContentBounds();
      await session.dock.place(tabId, bounds && { ...bounds, x: content.x + bounds.x, y: content.y + bounds.y });
    },
    async close(tabId) {
      if (!isTabId(tabId) || !session?.dock) return { released: true };
      return session.dock.close(tabId);
    },
    releaseAll: () => session?.closing ?? session?.dock.releaseAll(),
    holding: () => Boolean(session?.dock?.holding()),
    disconnect: () => session?.client.close(),
    // MD15, MD18: a main-owned box hides the shown programs first and shows them after.
    async coverPanes() {
      const dock = session?.dock;
      return dock ? dock.cover() : async () => {};
    },
    chooseOptIn: () => asking ??= chooseOptIn().finally(() => { asking = null; }),
  };
  return views;
}

module.exports = { createMacViews, macModules, helperPathOf };
