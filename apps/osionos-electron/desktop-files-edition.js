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

function wantsFilesEdition(env, configFile) {
  if (env.ASAP_LOCAL_STORE) return env.ASAP_LOCAL_STORE === "files";
  try { return JSON.parse(readFileSync(configFile, "utf8")).localStore === "files"; } catch { return false; }
}

// The router's attach and probe work for the databases store, or null when no binary ships.
// The systems store (Systems & data P1) lives beside mounts.json and is served only with it.
async function startRouter({ load, routerBinary, router = null, userDataDir, safeStorage, confirmAttach, confirmSystem, folderDialogs }) {
  if (!router && (!routerBinary || !existsSync(routerBinary))) {
    return { databases: null, serve: null, systems: null, stop: async () => {}, open: async () => ({ locked: false, count: 0 }) };
  }
  const { createRouterChild } = await load("routerChild.mjs");
  const { createFacadeCore } = await load("dataFacade.mjs");
  const dataDir = path.join(userDataDir, "files-edition");
  const child = router ?? createRouterChild({ binary: routerBinary, dataDir, acceptsUnverifiedSqlServer: trustsLocalSqlServerCertificate });
  // WHY: Electron does not await will-quit, so the process can exit before stop()'s SIGKILL grace fires.
  if (!router) process.once("exit", child.killNow);
  const databases = createDatabases({ file: path.join(dataDir, "mounts.json"), safeStorage, router: () => child, reservedPorts: () => [child.port()].filter(Boolean), confirm: confirmAttach, ...folderDialogs });
  const systems = createSystems({ file: path.join(dataDir, "systems.json"), safeStorage, confirm: confirmSystem });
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
  return { databases, serve: createFacadeCore({ routerUrl: child.url, key: child.key, mounts: databases.records }), systems, stop: child.stop, open };
}

// Sequence the one keychain read after the window is visible (KA1-KA3), then run launch offers.
function openAfterWindow({ win, openDatabases, onUnlocked = () => {}, delayMs = 100, fallbackMs = 15_000 }) {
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
async function startFilesEdition({ nativeDir, userDataDir, documentsDir, trash, routerBinary = null, router = null, safeStorage = null, confirmAttach = async () => false, confirmProvider = async () => false, confirmSystem = async () => false, confirmTrashFolder = async () => false, folderDialogs = {} }) {
  const load = (file) => import(pathToFileURL(path.join(nativeDir, file)).href);
  const codec = await load(path.join(".generated", "omdCodec.mjs"));
  const { openRegistry } = await load("localWorkspaces.mjs");
  const { createLocalSession } = await load("localSession.mjs");
  const { createLocalApi } = await load("localApi.mjs");
  const { guardFolders } = await load("folderLock.mjs");
  const { createAiProvider } = await load("aiProvider.mjs");
  const registry = openRegistry({ configPath: path.join(userDataDir, "files-edition", "workspaces.json"), base: path.join(documentsDir, "ASAP"), codec, trash, confirmTrashFolder });
  const session = createLocalSession({ ownerId: registry.ownerId, ownerName: registry.ownerName, workspaces: registry.list });
  const { databases, serve, systems, stop, open } = await startRouter({ load, routerBinary, router, userDataDir, safeStorage, confirmAttach, confirmSystem, folderDialogs });
  let opening = null;
  let resolveReady;
  const ready = new Promise((resolve) => { resolveReady = resolve; });
  const openDatabases = () => (opening ??= open().catch((e) => {
    console.error("[files] databases:", e?.message ?? e);
    return { locked: false, count: 0 };
  }).then((result) => { resolveReady(result); return result; }));
  const provider = createAiProvider({ file: path.join(userDataDir, "files-edition", "ai-provider.json"), files: sealedFiles(safeStorage), confirm: confirmProvider });
  return {
    localApi: createLocalApi({ session, registry, databases, serve, ai: { provider }, systems, viewsFile: path.join(userDataDir, "files-edition", "live-views.json"), whenReady: () => ready }),
    databases,
    openDatabases,
    whenReady: () => ready,
    stop,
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

module.exports = { wantsFilesEdition, startFilesEdition, openAfterWindow };
