"use strict";
// The files-only Local edition (groot ADR 0092): no backend process at all. The workspace
// folders are the store, the local API answers app://osionos/api/* inside this process, and
// the owner is signed in by a one-time handoff in the window URL's hash (F7). It is opt-in
// (ASAP_LOCAL_STORE=files, or "localStore":"files" baked into desktop-config.json) until
// ADR 0092's gates pass. Attached databases (F14 D2) run through the data-plane router, a child
// started only while one is attached, and only where the package ships its binary.
const os = require("node:os");
const path = require("node:path");
const { existsSync, readFileSync } = require("node:fs");
const { pathToFileURL } = require("node:url");
const { createDatabases } = require("./desktop-databases");
const { createSystems } = require("./desktop-systems");
const { trustsLocalSqlServerCertificate } = require("./desktop-mounts");
const { sealedFiles } = require("./desktop-seal");
const { keepDataPrivate } = require("./desktop-data-privacy");

function wantsFilesEdition(env, configFile) {
  if (env.ASAP_LOCAL_STORE) return env.ASAP_LOCAL_STORE === "files";
  try { return JSON.parse(readFileSync(configFile, "utf8")).localStore === "files"; } catch { return false; }
}

// Caveat: 5 s is MS40's bound on one link's stop, not a measured quit; a link still waiting for its
// ssh to close past it is quit anyway and left to the next launch's reaper (MS10).
const MACHINES_QUIT_MS = 5000;

// The machine boxes take their turn in the app's one box limiter, which the files host is handed
// too, so a machine box and a folder box never stack (MS47). The reaper runs before any link (MS10).
// Windows gets no registry until a Windows-runner test passes against a loopback sshd (MS27): the
// page API then refuses an ssh add and the frame host refuses a machine's hello.
async function startMachines({ load, file, safeStorage, confirmSystem, dataDir, machine, platform }) {
  const { createBoxLimiter } = await load("hostFsBoxes.mjs");
  const { SESSION_LIMITS } = await load("hostFsLimits.mjs");
  const { createMachineRegistry } = await load("machineRegistry.mjs");
  const { isFocused = () => false, linkOptions = {}, ...boxes } = machine;
  const inOneBox = createBoxLimiter({ isFocused, now: Date.now, limits: SESSION_LIMITS });
  const systems = createSystems({ file, safeStorage, confirm: confirmSystem, machine: { ...boxes, inOneBox } });
  const machines = platform === "win32" ? null : await createMachineRegistry({ systems, dataDir, linkOptions });
  return { systems, inOneBox, machines };
}

// The router's attach and probe work for the databases store, or null when no binary ships.
// The systems store (Systems & data P1) and the machines live beside mounts.json and are served only with it.
async function startRouter({ load, routerBinary, router = null, userDataDir, safeStorage, confirmAttach, confirmSystem, folderDialogs, machine, platform }) {
  if (!router && (!routerBinary || !existsSync(routerBinary))) {
    return { databases: null, serve: null, systems: null, machines: null, inOneBox: null, reservedPorts: () => [], stop: async () => {}, open: async () => ({ locked: false, count: 0 }) };
  }
  const { createRouterChild } = await load("routerChild.mjs");
  const { createFacadeCore } = await load("dataFacade.mjs");
  const dataDir = path.join(userDataDir, "files-edition");
  const child = router ?? createRouterChild({ binary: routerBinary, dataDir, acceptsUnverifiedSqlServer: trustsLocalSqlServerCertificate });
  // WHY: Electron does not await will-quit, so the process can exit before stop()'s SIGKILL grace fires.
  if (!router) process.once("exit", child.killNow);
  const reservedPorts = () => [child.port()].filter(Boolean);
  const databases = createDatabases({ file: path.join(dataDir, "mounts.json"), safeStorage, router: () => child, reservedPorts, confirm: confirmAttach, ...folderDialogs });
  const { systems, machines, inOneBox } = await startMachines({ load, file: path.join(dataDir, "systems.json"), safeStorage, confirmSystem, dataDir, machine, platform });
  const open = async () => {
    let attached;
    try { attached = databases.records(); } catch (e) {
      if (e?.code === "KEYCHAIN_LOCKED") return { locked: true };
      console.error("[files] databases:", e?.message ?? e);
      return { locked: false, count: 0 };
    }
    // A router that will not start leaves the workspace usable; the databases answer 503 until an attach retries.
    if (attached.length > 0) await child.setMounts(attached).catch((e) => console.error("[files] database router:", e.message));
    return { locked: false, count: attached.length };
  };
  const stop = async () => { await Promise.all([machines?.stopAll(), child.stop()]); };
  return { databases, serve: createFacadeCore({ routerUrl: child.url, key: child.key, mounts: databases.records }), systems, machines, inOneBox, reservedPorts, stop, open };
}

// Sequence the one keychain read after the window is visible (KA1-KA3), then run launch offers.
function openAfterWindow({ win, openDatabases, onUnlocked = () => {}, apps = null, delayMs = 100, fallbackMs = 15_000 }) {
  // The apps' channels need the window to answer to; a failure there never stops the databases.
  if (apps) Promise.resolve().then(apps).catch((e) => console.error("[desktop] apps:", e?.message ?? e));
  let started = false;
  let delayTimer = null;
  let fallbackTimer = null;
  const run = async () => {
    if (started) return;
    started = true;
    clearTimeout(delayTimer);
    clearTimeout(fallbackTimer);
    const result = await openDatabases();
    if (!result.locked && !win.isDestroyed()) onUnlocked();
  };
  const onShow = () => {
    clearTimeout(fallbackTimer);
    // Caveat: 100 ms after "show" is a fixed delay, not a compositor frame ack; on a slow GPU the prompt may still appear before the first painted frame, and on a fast one it delays database readiness by 100 ms.
    delayTimer = setTimeout(run, delayMs);
  };
  // Caveat: 15 s is arbitrary; if "ready-to-show" stalls longer (e.g. a very slow disk), the keychain prompt fires over an unshown window, and if the renderer hangs permanently, database requests wait up to 15 s.
  fallbackTimer = setTimeout(() => { win.removeListener("show", onShow); run(); }, fallbackMs);
  if (win.isVisible()) onShow(); else win.once("show", onShow);
}

// trash: (absolutePath) => Promise, Electron's shell.trashItem (F4). routerBinary, safeStorage and
// confirmAttach({engine, name, where}) => Promise<boolean> serve the attached databases (F14 D2).
// confirmProvider({host, loopback}) => Promise<boolean> is the owner's yes to an AI provider (ADR 0094 L4).
// folderDialogs {chooseFolder, confirmFolder}: the owner's pick and yes for "Attach a folder" (ruling attach-folder).
// confirmSystem({label, host}) => Promise<boolean> is the owner's yes to a named system (systems-p1 S1).
// confirmTrashFolder({name, count}) => Promise<boolean> is the owner's yes to trash a page's folder
// of pages with it in a folder they attached (ADR 0100 LF44).
// machine {confirmRoutes, confirmKey, isFocused, linkOptions}: the owner's two yeses to a machine,
// whether the window may open a box now, and createMachineLink's extra options (machines-ssh MS14).
// startPiecesHost({onMessage, onExit}) => {post, kill} forks pieces-host.js; null serves no connected apps.
// confirmConnect({app, verified}) => Promise<boolean> is the owner's yes to keep an app's key.
// composio { confirm, openExternal }: the owner's yes to Composio's disclosure, and the browser for its sign-in pages.
async function startFilesEdition({ nativeDir, userDataDir, documentsDir, firstWorkspaceDir = null, trash, routerBinary = null, router = null, safeStorage = null, confirmAttach = async () => false, confirmProvider = async () => false, startPiecesHost = null, confirmConnect = async () => false, composio = null, confirmSystem = async () => false, confirmTrashFolder = async () => false, folderDialogs = {}, machine = {}, platform = process.platform }) {
  const load = (file) => import(pathToFileURL(path.join(nativeDir, file)).href);
  try {
    const kept = keepDataPrivate(userDataDir, { platform });
    if (kept === "repaired" || kept === "not-yours") console.error(`[files] ASAP's data folder: ${kept}`);
  } catch (error) { console.error("[files] ASAP's data folder:", error.message); }
  const codec = await load(path.join(".generated", "omdCodec.mjs"));
  const { openRegistry } = await load("localWorkspaces.mjs");
  const { createLocalSession } = await load("localSession.mjs");
  const { createLocalApi } = await load("localApi.mjs");
  const { createLocalBoards } = await load("localBoards.mjs");
  const { guardFolders } = await load("folderLock.mjs");
  const { createAiProvider } = await load("aiProvider.mjs");
  const { createDayCounter } = await load("localAiGuess.mjs");
  const base = path.join(documentsDir, "ASAP");
  const registry = openRegistry({ configPath: path.join(userDataDir, "files-edition", "workspaces.json"), base, firstBase: firstWorkspaceDir ?? base, codec, trash, confirmTrashFolder });
  const session = createLocalSession({ ownerId: registry.ownerId, ownerName: registry.ownerName, workspaces: registry.list });
  const { databases, serve, systems, machines, inOneBox, reservedPorts, stop, open } = await startRouter({ load, routerBinary, router, userDataDir, safeStorage, confirmAttach, confirmSystem, folderDialogs, machine, platform });
  let opening = null;
  let resolveReady;
  const ready = new Promise((resolve) => { resolveReady = resolve; });
  const openDatabases = () => (opening ??= open().catch((e) => {
    console.error("[files] databases:", e?.message ?? e);
    return { locked: false, count: 0 };
  }).then((result) => { resolveReady(result); return result; }));
  const provider = createAiProvider({ file: path.join(userDataDir, "files-edition", "ai-provider.json"), files: sealedFiles(safeStorage), confirm: confirmProvider });
  const { createPiecesHost, createIntegrations } = await load("integrations.mjs");
  const piecesHost = startPiecesHost ? createPiecesHost({ startHost: startPiecesHost }) : null;
  const integrations = piecesHost && createIntegrations({ file: path.join(userDataDir, "files-edition", "integrations.json"), files: sealedFiles(safeStorage), host: piecesHost, confirm: confirmConnect });
  const composioApi = composio && (await load("composio.mjs")).createComposio({ file: path.join(userDataDir, "files-edition", "composio.json"), files: sealedFiles(safeStorage), ...composio });
  // The owner's apps: their file, and the one listener the health checks set once the window exists.
  const appsFile = path.join(userDataDir, "files-edition", "apps.json");
  const appWritten = [];
  const { readLocalApps, appAddressReader } = await load("localApps.mjs");
  return {
    // electron { session, ipcMain, app, allowed, window, webTab, dialog, shell, nativeImage, screen }: the dropped-shortcut reader, the health
    // checks, then the apps' own views when the web tab is on (desktop-app-drop.js, desktop-app-health.js,
    // desktop-app-views.js). Resolves to the health service, null when health is off.
    startApps: async (electron) => {
      require("./desktop-app-drop").registerAppDrop({ ipcMain: electron.ipcMain, allowed: electron.allowed, nativeDir, parse: codec.parseDroppedFile });
      // The programs on this computer: nothing is listed until the Apps desktop asks (AO113); on
      // Linux X11 one opens inside its pane (ruling PH1–PH12), the X connection made on first ask.
      const scope = `user:${registry.ownerId}`;
      // Where a program opens (ruling apps-one-runtime OR11): only where app views can show it;
      // its address store stays unread until the owner first asks main's box.
      let appViews = null;
      const opensAs = electron.webTab ? require("./desktop-opens-as").createOpensAs({ BrowserWindow: electron.BrowserWindow, ipcMain: electron.ipcMain, file: path.join(userDataDir, "files-edition", "opens-as.json"), userData: userDataDir, scope, nativeDir, views: () => appViews, mainWindow: electron.window }) : null;
      const systemApps = await require("./desktop-system-apps").startSystemApps({ ...electron, nativeDir, stateDir: path.join(userDataDir, "files-edition"), platform, home: require("node:os").homedir(), opensAs });
      await require("./desktop-program-views").startProgramViews({ ...electron, systemApps, nativeDir, platform, configFile: path.join(__dirname, "desktop-config.json"), optInFile: path.join(userDataDir, "files-edition", "program-panes.json") });
      const apps = { rows: () => readLocalApps(appsFile), ...appAddressReader(codec), ownPorts: reservedPorts, onWritten: (listener) => { appWritten.push(listener); } };
      const health = await require("./desktop-app-health").startAppHealth({ ...electron, nativeDir, stateFile: path.join(userDataDir, "files-edition", "app-health.json"), scope, apps });
      if (electron.webTab) {
        const { resolvedClass } = await load("appProbe.mjs");
        appViews = await require("./desktop-app-views").startAppViews({ ...electron, tabs: electron.webTab, userData: userDataDir, scope, pinsOf: health?.pinsOf, programs: opensAs, apps: { ...apps, classesOf: (addresses) => resolvedClass(addresses, apps.classOf) } });
      }
      return health;
    },
    localApi: createLocalApi({ session, registry, pagesToGraph: codec.pagesToGraph, boards: createLocalBoards({ registry, contract: codec.boardContract }), databases, serve, ai: { provider, guessCounter: createDayCounter({ file: path.join(userDataDir, "files-edition", "ai-guess-day.json") }) }, integrations, composio: composioApi, systems, machines, platform,
      appsFiles: { file: appsFile, installedFile: path.join(userDataDir, "files-edition", "installed-apps.json"), onWritten: (change) => { for (const listener of appWritten) listener(change); } },
      rules: codec,
      viewsFile: path.join(userDataDir, "files-edition", "live-views.json"), whenReady: () => ready }),
    databases,
    machines,
    systems,
    // The box limiter startFilesHost takes, null with no router (then no machine box exists).
    inOneBox,
    openDatabases,
    whenReady: () => ready,
    stop: async () => { piecesHost?.stop(); await stop(); },
    // listener({workspaceId, changed, removed}): pages changed on disk by another program (F16).
    watchPages: (listener) => registry.watch(listener),
    // RW7: the first pass reads every file (about 2 s at 100 000 rows, rows bench 2026-12-09), so
    // it runs before the window loads, once the watcher is up, and the store starts fresh.
    // A folder that fails here fails again on the app's first request, where the error is shown.
    openStores: () => registry.stores().forEach((store) => { try { store.reconcile(); } catch (e) { console.error("[files] first pass:", e.message); } }),
    // Each load of the app's home gets a fresh handoff; the app clears it from the URL.
    // onElsewhere({dir, host, since}): a folder is open on another computer too (F15). Returns stop().
    // The workspace folders, which the folder view refuses as roots (ADR 0098 LF14) except the
    // one root each attached folder came from (ADR 0100 LF39).
    workspaceFolders: () => registry.list().map((w) => ({ dir: w.settings.localFolder, rootId: w.settings.rootId ?? null })),
    // An attached folder takes no lock file: nothing is written there before the first edit (LF42).
    guardFolders: (onElsewhere) => guardFolders({ folders: () => registry.list().filter((w) => !w.settings.external).map((w) => w.settings.localFolder), host: os.hostname(), pid: process.pid, onElsewhere }),
    // The registry's attach side, for the folder view's asWorkspace, pageOf and removeRoot (ADR 0100).
    workspaces: registry,
    homeUrl: () => `app://osionos/index.html#bridge_token=${session.rearm()}`,
  };
}

// A machine asleep with the laptop is pinged on wake (MS13), and every machine's ssh is stopped
// before the app quits: before-quit is held once, for at most quitBudgetMs (MS10, MS40).
function watchMachines({ machines, powerMonitor, app, quitBudgetMs = MACHINES_QUIT_MS }) {
  const log = (e) => console.error("[machines]", e?.message ?? e);
  powerMonitor.on("resume", () => { machines.resumeAll().catch(log); });
  let stopping = null;
  let stopped = false;
  app.on("before-quit", (event) => {
    if (stopped) return;
    event.preventDefault();
    if (stopping) return;
    let timer;
    const budget = new Promise((resolve) => { timer = setTimeout(resolve, quitBudgetMs); });
    stopping = Promise.race([machines.stopAll().catch(log), budget]).then(() => {
      clearTimeout(timer);
      stopped = true;
      app.quit();
    });
  });
}

module.exports = { wantsFilesEdition, startFilesEdition, openAfterWindow, watchMachines };
