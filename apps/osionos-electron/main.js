// ===========================================================================
// osionos desktop — Electron main process.
//
// Renders the bundled offline osionos (renderer/) with Chromium (fast on every
// OS, unlike Tauri's WebKitGTK on Linux), boots the local Track Binocle BaaS in
// the background, and provides a window whose chrome is the app's own top bar
// (its window controls call the preload bridge; macOS keeps the system's buttons).
// ===========================================================================
const { app, BrowserWindow, dialog, ipcMain, shell, protocol, net, Menu, globalShortcut, session, utilityProcess, MessageChannelMain, safeStorage, screen, webFrameMain } = require("electron");
const path = require("node:path");
const { existsSync, readFileSync } = require("node:fs");
const crypto = require("node:crypto");
const { createExternalOpenThrottle, isExternalHttpUrl, isAppPageUrl, isMachineWindowUrl, isAllowedSubframeUrl, senderAllowed, inlineScriptHashes, frameOriginsFrom, rendererCsp, editionOf, cspHeaderName, webSecurityFor, baasTargetOf, isLoopbackUrl } = require("./desktop-guards");
const { applyTailnetBypass } = require("./desktop-proxy");
const { bootSuite } = require("./desktop-backend");
const { ptyEnabledFor, terminalViewFor, createPtyBroker } = require("./desktop-pty");
const { createTerminalView } = require("./desktop-terminal-view");
const { createAppHandler } = require("./desktop-app-protocol");
const { wireWindowKeys } = require("./desktop-keys");
const { activeProfile, customOrigin, partitionFor, isSameOrigin } = require("./desktop-profiles");
const { startRemoteProfile, createServerChooser } = require("./desktop-server-window");
const { createMountsWindow } = require("./desktop-mounts-window");
const { wantsFilesEdition, startFilesEdition } = require("./desktop-files-edition");
const { wantsLocalFolders, startFilesHost, askOver, trashFolderBox } = require("./desktop-files-host");
const { titleBarOptions, hasNativeButtons, reportMaximized, reportFullScreen, registerWindowIpc } = require("./desktop-window");

// The renderer (secure app:// origin) calls the plain-HTTP query-router same-origin via
// app://osionos/__baas/*, relayed here in main: a direct http:// fetch is upgraded to https
// and fails. OSIONOS_BAAS_URL overrides the target; build.sh with OSIONOS_DESKTOP_BAAS_URL
// bakes one into desktop-config.json, so a menu launch reaches it with no environment.
function bakedBaasUrl() {
  try { return JSON.parse(readFileSync(path.join(__dirname, "desktop-config.json"), "utf8")).baasUrl || ""; }
  catch { return ""; }
}
const BAAS_TARGET = baasTargetOf(process.env.OSIONOS_BAAS_URL, bakedBaasUrl());

// Serve the bundled renderer from a stable app:// origin (so the bridge's CORS
// can allow it) instead of file:// (origin "null", which CORS rejects). Must be
// registered before the app is ready. webSecurity depends on the edition (see EDITION).
// standard + secure apply to every host, so app://terminal (ADR 0039) is its own secure origin.
protocol.registerSchemesAsPrivileged([
  { scheme: "app", privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true } },
]);

// Chromium GPU: rasterize on the GPU even if the driver is on the blocklist
// (helps AMD/Mesa on Linux). Safe no-ops elsewhere.
app.commandLine.appendSwitch("enable-gpu-rasterization");
app.commandLine.appendSwitch("ignore-gpu-blocklist");
app.commandLine.appendSwitch("enable-zero-copy");
// Mouse wheel: Chromium eases each notch over ~100ms ("smooth scrolling"), which
// on Linux feels like hesitation/lag with a real mouse. Disable -> instant,
// 1:1 wheel scrolling.
app.commandLine.appendSwitch("disable-smooth-scrolling");
// The sandbox is chosen before this file runs: on Linux, linux-launcher.js (the packaged
// executable) passes --no-sandbox where Chromium's sandbox cannot start.

// WHY: FULL and FILES enforce the CSP with webSecurity on after their clean C15 smokes; LOCAL waits for its own.
// Ponytail: the edition is inferred, not declared — a LOCAL build launched without
// OSIONOS_LOCAL_COMPOSE reads as FULL and gets the stricter settings (fails toward
// enforcement; its :4000 calls then rely on the bridge's CORS). Escape hatch: set the env.
const IS_FILES = wantsFilesEdition(process.env, path.join(__dirname, "desktop-config.json"));
// "This computer" in the Explorer (groot ADR 0098): app://files, framed by the tree and by each file pane, FILES only (LF22).
const LOCAL_FOLDERS = IS_FILES && wantsLocalFolders(process.env, path.join(__dirname, "desktop-config.json"));
// The packaged router (build.sh --files), else one next to a dev checkout; absent → no databases.
const routerBinary = () => [process.resourcesPath, __dirname].filter(Boolean)
  .map((dir) => path.join(dir, "router-runtime", process.platform === "win32" ? "data-plane-router.exe" : "data-plane-router")).find(existsSync) ?? null;
// An attach asked for by the app's page: only the owner's click in this native dialog lets the router dial it.
const confirmAttach = async ({ engine, name, where }) => (await dialog.showMessageBox({
  type: "question", buttons: ["Attach", "Cancel"], defaultId: 1, cancelId: 1, title: "Attach a database",
  message: `Attach the ${engine} database "${name}"?`, detail: `ASAP will connect to ${where} with the credentials you entered.`,
})).response === 0;
// An AI provider saved by the page (ADR 0094 L4): the host is the URL parser's punycode form, so a
// look-alike Unicode name shows as xn--…; Cancel is the default and the Escape answer.
const confirmProvider = async ({ host, loopback }) => (await dialog.showMessageBox(...(mainWindow && !mainWindow.isDestroyed() ? [mainWindow] : []), {
  type: "question", buttons: ["Use this provider", "Cancel"], defaultId: 1, cancelId: 1, title: "Use an AI provider",
  message: `Send AI prompts to ${host}?`,
  detail: loopback ? `${host} is on this computer: prompts stay on this device.` : `Prompts and the text you ask about will leave this device for ${host}, with the key you entered.`,
})).response === 0;
// A system named by the page (ruling systems-p1 S1): the name and host the owner is about to store.
const confirmSystem = async ({ label, host }) => (await dialog.showMessageBox(...(mainWindow && !mainWindow.isDestroyed() ? [mainWindow] : []), {
  type: "question", buttons: ["Save system", "Cancel"], defaultId: 1, cancelId: 1, title: "Save a system",
  message: `Save the system "${label}"?`, detail: `ASAP will remember ${host} under this name. It connects to nothing now.`,
})).response === 0;
const EDITION = editionOf({ isFiles: IS_FILES, localCompose: process.env.OSIONOS_LOCAL_COMPOSE });
let filesEdition = null, stopFolderGuard = null, filesHost = null, mountsWindow = null;
const appHome = () => (filesEdition ? filesEdition.homeUrl() : "app://osionos/index.html");
// Local runs this build's own app; a remote profile loads that server's web app and starts
// nothing here (ADR 0091 L14/L15). Ctrl/Cmd+Shift+S switches, by relaunch.
const PROFILES_FILE = path.join(app.getPath("userData"), "profiles.json");
const PROFILE = activeProfile(PROFILES_FILE);
const isRemoteContents = (contents) => PROFILE.origin !== null && contents.session === session.fromPartition(partitionFor(PROFILE.origin));
// One files install, one process: a second launch would race this one for the workspace
// folders and the router, so it focuses the running window instead.
if (IS_FILES && !app.requestSingleInstanceLock()) app.exit(0);
app.on("second-instance", () => {
  const win = BrowserWindow.getAllWindows()[0];
  if (win) { if (win.isMinimized()) win.restore(); win.focus(); }
});

let mainWindow = null;

// Every WebContents gets the same guards (per-window wiring missed child windows). The main
// frame never leaves app://osionos: the Mail/Calendar buttons set location.href to an external
// URL, which would strand the user on a page with no titlebar, so it opens in the system browser.
// A machine window (/machine, C23) is this machine's own IDE page, opened as a child window so the
// app can hand it a session through window.opener; it is the only page allowed off app://osionos,
// and only in a window the app opened. Its inherited preload is inert there: win:* is accepted from
// the main window alone (C12).
const MACHINE_WINDOW = { width: 1400, height: 900, frame: true, autoHideMenuBar: true, backgroundColor: "#ffffff" };
app.on("web-contents-created", (_e, contents) => {
  const openThrottle = createExternalOpenThrottle();
  const remote = isRemoteContents(contents);
  const isMachinePage = (url) => !remote && contents.opener != null && isMachineWindowUrl(url);
  const isOwnPage = (url) => (remote ? isSameOrigin(url, PROFILE.origin) : isAppPageUrl(url) || isMachinePage(url));
  contents.setWindowOpenHandler(({ url }) => {
    if (!remote && isMachineWindowUrl(url)) return { action: "allow", overrideBrowserWindowOptions: MACHINE_WINDOW };
    if (isExternalHttpUrl(url)) {
      if (openThrottle.allow()) shell.openExternal(url);
      else console.warn("window.open throttled for host " + new URL(url).host);
    }
    return { action: "deny" };
  });
  contents.on("will-attach-webview", (e) => e.preventDefault());
  contents.on("will-navigate", (e, url) => {
    if (isOwnPage(url)) return;
    e.preventDefault();
    if (isExternalHttpUrl(url)) shell.openExternal(url);
  });
  contents.on("will-frame-navigate", (d) => {
    const allowed = d.isMainFrame ? isOwnPage(d.url) : isAllowedSubframeUrl(d.url, { filesFrame: LOCAL_FOLDERS && !remote }) || (remote && isSameOrigin(d.url, PROFILE.origin));
    if (!allowed) d.preventDefault();
  });
});

// WHY: win:* registered once here so a second window cannot double-register; the C12 sender check stops framed pages driving the window.
const workAreaOf = (w) => screen.getDisplayMatching(w.getBounds()).workArea;
const appTopFrame = (event) => senderAllowed(event, mainWindow && mainWindow.webContents);
registerWindowIpc(ipcMain, { allowed: appTopFrame, current: () => mainWindow, workAreaOf });

// The local terminal (devil verdict 2026-10-31): FULL in the app's panel (C2); FILES in a view on
// app://terminal laid over that panel (ADR 0097), so the app's page never holds a pty: it can only
// place, show or hide the view. Shells live in a utilityProcess started on the first create
// (C6); create and kill are re-checked by the broker against the one webContents allowed to drive
// them (C5, T4). Each pty's I/O runs on its own MessageChannelMain, page to host, never through
// main (ADR 0039).
const PTY_ENABLED = ptyEnabledFor(EDITION);
const TERMINAL_VIEW = terminalViewFor(EDITION) && !PROFILE.origin;
const terminalView = TERMINAL_VIEW ? createTerminalView({ endShells: (id) => ptyBroker.killOwnedBy(id), mainWindow: () => mainWindow, allowed: appTopFrame }) : null;
const ptyBroker = PTY_ENABLED || TERMINAL_VIEW ? createPtyBroker({
  senderAllowed: TERMINAL_VIEW ? (event, contents) => senderAllowed(event, contents, "terminal") : senderAllowed,
  mainContents: TERMINAL_VIEW ? terminalView.contents : () => mainWindow && mainWindow.webContents,
  startHost: startPtyHost,
  randomId: () => crypto.randomUUID(),
  createChannel: () => new MessageChannelMain(),
}) : null;
if (terminalView) {
  ipcMain.on("terminal:place", terminalView.placeFromApp);
  ipcMain.on("terminal:show", terminalView.showFromApp);
}
function startPtyHost() {
  const child = utilityProcess.fork(path.join(__dirname, "pty-host.js"), [], { serviceName: "osionos-terminal" });
  child.on("message", (message) => ptyBroker.onHostMessage(message));
  child.on("exit", () => ptyBroker.onHostExit());
  return { post: (message, ports) => child.postMessage(message, ports) };
}
if (ptyBroker) {
  ipcMain.handle("pty:create", (event, cols, rows) => ptyBroker.create(event, cols, rows));
  ipcMain.on("pty:kill", (event, id) => ptyBroker.kill(event, id));
}

function createWindow() {
  const win = new BrowserWindow({
    width: 1280,
    height: 832,
    minWidth: 960,
    minHeight: 600,
    ...titleBarOptions(process.platform),
    backgroundColor: "#111317",
    show: false,
    autoHideMenuBar: true,
    icon: path.join(__dirname, "icon.png"),
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: true,
      // WHY: on in FULL and FILES (their C15 smokes ran clean; the bridge allows
      // app://osionos by CORS), off in LOCAL until its smoke runs (C15). While off, the
      // navigation/window-open guards (web-contents-created) keep foreign pages out
      // of this window, and authz stays in the auth-gateway + Postgres RLS.
      webSecurity: webSecurityFor(EDITION),
      additionalArguments: [...(PTY_ENABLED ? ["--osionos-pty"] : []), ...(IS_FILES ? ["--osionos-files"] : []), ...(LOCAL_FOLDERS ? ["--osionos-local-folders"] : []), ...(hasNativeButtons(process.platform) ? ["--osionos-native-buttons"] : [])],
    },
  });
  mainWindow = win;
  // A reload, a renderer crash or a closed window ends the page that owned the shells (C6).
  const contentsId = win.webContents.id;
  const endShells = () => { if (ptyBroker) ptyBroker.killOwnedBy(contentsId); };
  win.webContents.on("did-start-navigation", (details) => { if (details.isMainFrame && !details.isSameDocument) endShells(); });
  win.webContents.on("render-process-gone", endShells);
  win.webContents.on("destroyed", endShells);
  // A destroyed BrowserWindow throws on .webContents; the win:* handlers read it on every message.
  win.on("closed", () => { if (mainWindow === win) mainWindow = null; });

  reportMaximized(win, workAreaOf, (maximized) => win.webContents.send("win:maximized", maximized));
  reportFullScreen(win, (fullScreen) => win.webContents.send("win:fullscreen", fullScreen));
  win.once("ready-to-show", () => win.show());
  win.loadURL(appHome());

  // Black-screen recovery: the titlebar + UI live in the renderer, so a crashed or
  // hung renderer leaves you with no window controls. Reload back to the app home
  // automatically; Ctrl/Cmd+Shift+R (global, below) is the manual escape hatch.
  win.webContents.on("render-process-gone", () => { try { win.loadURL(appHome()); } catch { /* */ } });
  win.webContents.on("unresponsive", () => { try { win.webContents.reload(); } catch { /* */ } });

  wireWindowKeys(win.webContents, appHome);
  if (terminalView) terminalView.attach(win);
}

app.whenReady().then(async () => {
  // No native application menu: the app uses its own custom titlebar, and the GTK
  // global-menu integration otherwise spams LIBDBUSMENU-GLIB-WARNING on Linux.
  Menu.setApplicationMenu(null);
  const rendererDir = path.join(__dirname, "renderer");
  // WHY: the file responses carry this CSP (enforced in FULL and FILES, Report-Only in LOCAL); [] hashes on read failure keeps the header present.
  const frameOrigins = frameOriginsFrom(process.env.OSIONOS_FRAME_ORIGINS);
  let rendererPolicy = rendererCsp({ scriptHashes: [], frameOrigins, filesFrame: LOCAL_FOLDERS });
  try {
    const html = readFileSync(path.join(rendererDir, "index.html"), "utf8");
    rendererPolicy = rendererCsp({ scriptHashes: inlineScriptHashes(html), frameOrigins, filesFrame: LOCAL_FOLDERS });
  } catch (err) {
    console.error("[desktop] renderer CSP fallback without hashes:", err && err.message ? err.message : err);
  }
  const openChooser = createServerChooser({
    profilesFile: PROFILES_FILE, active: PROFILE, customOrigin: customOrigin(PROFILES_FILE),
    beforeRelaunch: async () => { if (filesEdition) await filesEdition.stop(); },
  });
  globalShortcut.register("CommandOrControl+Shift+S", openChooser);
  if (PROFILE.origin) {
    mainWindow = await startRemoteProfile(PROFILE.origin);
    mainWindow.on("closed", () => { mainWindow = null; });
    return;
  }
  if (IS_FILES) {
    try {
      filesEdition = await startFilesEdition({ nativeDir: path.join(__dirname, "native"), userDataDir: app.getPath("userData"), documentsDir: app.getPath("documents"), trash: (p) => shell.trashItem(p), routerBinary: routerBinary(), safeStorage, confirmAttach, confirmProvider, confirmSystem, confirmTrashFolder: (q) => askOver(dialog, mainWindow && !mainWindow.isDestroyed() ? mainWindow : null, trashFolderBox(q)), folderDialogs: require("./desktop-folder-dialogs").folderDialogs({ dialog, window: () => mainWindow }) });
    } catch (e) { dialog.showErrorBox("ASAP could not open its workspace folders", e && e.message ? e.message : String(e)); app.exit(1); return; }
    filesEdition.watchPages((change) => { if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send("asap:pages-changed", change); });
    filesEdition.openStores();
    stopFolderGuard = filesEdition.guardFolders(({ dir, host, since }) => dialog.showMessageBox({
      type: "warning", title: "Folder open on another computer",
      message: `${path.basename(dir)} is also open on ${host}`,
      detail: `${dir} was in use on ${host} at ${since}. Editing it on both computers at once can leave conflict copies from your sync client. Close it on ${host} first.`,
    }));
    // Ctrl/Cmd+Shift+D: the owner's own databases, where the package ships the router (F14 D2).
    if (filesEdition.databases) globalShortcut.register("CommandOrControl+Shift+D", () => (mountsWindow ??= createMountsWindow({ databases: filesEdition.databases, whenReady: filesEdition.whenReady })).open());
    // A host that fails to start leaves app://files a 404; the workspace itself still opens.
    if (LOCAL_FOLDERS) filesHost = await startFilesHost({ nativeDir: path.join(__dirname, "native"), userDataDir: app.getPath("userData"), home: app.getPath("home"), appPaths: [__dirname, process.resourcesPath].filter(Boolean), asapDir: path.join(app.getPath("documents"), "ASAP"), workspaceDirs: filesEdition.workspaceFolders, workspaces: filesEdition.workspaces, session: session.defaultSession, webFrameMain, dialog, window: () => mainWindow }).catch((e) => { console.error("[files] this computer:", e.message); return null; });
  }
  protocol.handle("app", createAppHandler({ net, rendererDir, baasTarget: BAAS_TARGET, rendererPolicy, rendererCspHeader: cspHeaderName(EDITION), localApi: filesEdition && filesEdition.localApi, filesApi: filesHost && filesHost.handle, terminalTopLevel: TERMINAL_VIEW }));
  // A grobase elsewhere (the tailnet data center) leaves nothing on this machine to boot.
  if (!IS_FILES && isLoopbackUrl(BAAS_TARGET)) {
    bootSuite();
  }
  // Before the first request: the data center's tailnet goes direct, the rest keeps the system proxy.
  try {
    const bypass = await applyTailnetBypass(session.defaultSession, BAAS_TARGET);
    if (bypass) console.info(`[desktop] direct to the tailnet (${bypass.proxyBypassRules}); other traffic via ${bypass.proxyRules}`);
  } catch (e) {
    console.error("[desktop] tailnet proxy exception not applied; every request uses the system proxy:", e && e.message ? e.message : e);
  }
  createWindow();
  if (filesEdition) require("./desktop-files-edition").openAfterWindow({ win: mainWindow, openDatabases: filesEdition.openDatabases, onUnlocked: () => { if (filesEdition.databases) require("./desktop-engine-offer").launchOffers({ win: mainWindow, dialog, documentsDir: app.getPath("documents"), userDataDir: app.getPath("userData"), databases: filesEdition.databases, openAttach: (fill) => (mountsWindow ??= createMountsWindow({ databases: filesEdition.databases, whenReady: filesEdition.whenReady })).open(fill) }); } });
  // OS-level recovery that works even if the renderer is completely dead (a black
  // screen can't receive in-page keystrokes): Ctrl/Cmd+Shift+R reloads to the app home.
  globalShortcut.register("CommandOrControl+Shift+R", () => {
    const w = BrowserWindow.getFocusedWindow() || BrowserWindow.getAllWindows()[0];
    if (w) w.loadURL(appHome());
  });
  app.on("activate", () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

// Stop the files edition (watchers, folder locks, the router child) on exit.
app.on("before-quit", () => {
  globalShortcut.unregisterAll();
  if (stopFolderGuard) { stopFolderGuard(); stopFolderGuard = null; }
  if (filesHost) { filesHost.stop(); filesHost = null; }
  if (filesEdition) filesEdition.stop().catch(() => {});
});

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") app.quit();
});
