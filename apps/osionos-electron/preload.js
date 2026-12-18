// Preload bridge: exposes a tiny, safe window-control API to the renderer so
// the app's own top bar can drive the window (frameless, or with the system's buttons on macOS).
// contextIsolation is on, so nothing else from Node leaks into the page.
// C12: the main process accepts win:* only from the main window's top frame at app://osionos/.
const { contextBridge, ipcRenderer, webFrame, webUtils } = require("electron");

// The local terminal (devil verdict 2026-10-31, C2/C5): only the FULL edition's main window is
// started with --osionos-pty, and a child window inheriting this preload (the machine window,
// http://127.0.0.1) never sees the API. The main process re-checks every call regardless.
const ptyAllowed = process.argv.includes("--osionos-pty") && location.origin === "app://osionos";

// Each pty's port arrives from main and is reposted to this window, the app's main world, as
// { type: "osionos-pty-port", id } (ADR 0039). contextBridge cannot carry a MessagePort, so the
// panel must check event.source === window before it trusts one: embeds post to the same event.
function localPtyApi() {
  const exits = new Map();
  ipcRenderer.on("pty:exit", (_event, id, exitCode) => {
    for (const cb of exits.get(id) || []) cb(exitCode);
  });
  ipcRenderer.on("pty:port", (event, message) => {
    const id = message && message.id;
    if (typeof id !== "string" || event.ports.length !== 1) {
      for (const port of event.ports) port.close();
      return;
    }
    window.postMessage({ type: "osionos-pty-port", id }, location.origin, [event.ports[0]]);
  });
  const onExit = (id, cb) => {
    const set = exits.get(id) || new Set();
    set.add(cb);
    exits.set(id, set);
    return () => {
      set.delete(cb);
      if (set.size === 0) exits.delete(id);
    };
  };
  return {
    create: (cols, rows) => ipcRenderer.invoke("pty:create", cols, rows),
    kill: (id) => ipcRenderer.send("pty:kill", id),
    onExit,
  };
}

// The files-only edition (groot ADR 0092 F16) names pages another program changed on disk.
const filesEdition = process.argv.includes("--osionos-files") && location.origin === "app://osionos";
// Only that app://files is served (ADR 0098 LF24); the page holds no fs API, the folder view's frame does (LF3).
const localFolders = filesEdition && process.argv.includes("--osionos-local-folders");
const ids = (v) => (Array.isArray(v) ? v.filter((x) => typeof x === "string") : []);
function onPagesChanged(listener) {
  const relay = (_event, c) => {
    if (c && typeof c.workspaceId === "string") listener({ workspaceId: c.workspaceId, changed: ids(c.changed), removed: ids(c.removed) });
  };
  ipcRenderer.on("asap:pages-changed", relay);
  return () => ipcRenderer.removeListener("asap:pages-changed", relay);
}

// The health of the owner's apps as this device sees it (Apps OS S1): the page reads the last
// results and is told of each change; check(appId) is the owner opening or re-checking one app.
// A shortcut dropped on a list of apps: main gets the file's path and answers with the address
// and the name it holds, or a refusal (ruling apps-os AO41). The page never sees the path.
const appDropApi = () => ({ read: (file) => ipcRenderer.invoke("apps:read-shortcut", webUtils.getPathForFile(file)) });

// The programs on this computer (ruling apps-os AO109–AO120): the page names one by the id main
// made, and adds one only through main's own dialog; it never sends a path to start.
const systemAppsApi = () => ({
  list: () => ipcRenderer.invoke("systemApps:list"),
  icon: (id) => ipcRenderer.invoke("systemApps:icon", id),
  launch: (id) => ipcRenderer.invoke("systemApps:launch", id),
  hide: (id, hidden) => ipcRenderer.invoke("systemApps:hide", id, hidden === true),
  addProgram: () => ipcRenderer.invoke("systemApps:add-program"),
  addFolder: () => ipcRenderer.invoke("systemApps:add-folder"),
  remove: (entry) => ipcRenderer.invoke("systemApps:remove", entry),
  // Main's own box asks for the address (ruling apps-one-runtime OR11, OR17): the page sends only the id.
  chooseOpensAs: (id) => ipcRenderer.invoke("systemApps:chooseOpensAs", id),
  storageOf: (id) => ipcRenderer.invoke("systemApps:storageOf", id),
  onChange: relayTo("systemApps:changed"),
});

const appHealthApi = () => ({
  list: () => ipcRenderer.invoke("apps:health-list"),
  check: (appId) => ipcRenderer.send("apps:health-check", appId),
  onChange: relayTo("apps:health-changed"),
});

// Relays one boolean window state from main to the page's listener; returns the unsubscribe function.
const onState = (channel) => (listener) => {
  const relay = (_event, on) => listener(on === true);
  ipcRenderer.on(channel, relay);
  return () => ipcRenderer.removeListener(channel, relay);
};

// The web tab (ADR 0111, contract 2026-12-14): main started this window with the flag only where
// the tab is on (BD6, SB1), and re-checks every call against the app's top frame (C12).
const webTabAllowed = process.argv.includes("--osionos-web-tab") && location.origin === "app://osionos";
const relayTo = (channel) => (listener) => {
  const relay = (_event, message) => listener(message);
  ipcRenderer.on(channel, relay);
  return () => ipcRenderer.removeListener(channel, relay);
};
// A program from this computer shown inside its pane (Linux X11, ruling PH1–PH12). close() is for a
// tab that has left the layout: main hides the program and asks it to close (PH8). chooseOptIn()
// asks the owner in main's own box (PP16); the page only learns { ok, on }.
const programsApi = () => ({
  available: () => ipcRenderer.invoke("programs:available"),
  chooseOptIn: () => ipcRenderer.invoke("programs:chooseOptIn"),
  open: (tabId, appId) => ipcRenderer.invoke("programs:open", tabId, appId),
  place: (tabId, rect) => ipcRenderer.send("programs:place", tabId, rect),
  close: (tabId) => ipcRenderer.invoke("programs:close", tabId),
  onState: relayTo("programs:state"),
});

const browserApi = () => ({
  open: (tabId, text) => ipcRenderer.invoke("browser:open", tabId, text),
  // A link or a search the page menu offered (WM1): main opens only what it granted itself.
  openLink: (tabId, fromTabId, url) => ipcRenderer.invoke("browser:open-link", tabId, fromTabId, url),
  onMenuOpen: relayTo("browser:menu-open"),
  search: (tabId, template, query) => ipcRenderer.invoke("browser:search", tabId, template, query),
  openPreview: (tabId, url, options) => ipcRenderer.invoke("browser:preview", tabId, url, { live: options?.live === true }),
  refreshPreview: (tabId) => ipcRenderer.invoke("browser:preview-refresh", tabId),
  // An app of the owner's, by its id: main reads the address from the app's record (ruling apps-os
  // AO35). Only the files edition keeps apps, so only it answers the channel.
  ...(filesEdition ? { openApp: (tabId, appId) => ipcRenderer.invoke("apps:open", tabId, appId), onSnapshot: relayTo("browser:snapshot") } : {}),
  place: (tabId, rect) => ipcRenderer.send("browser:place", tabId, rect),
  act: (tabId, action) => ipcRenderer.send("browser:act", tabId, action),
  close: (tabId) => ipcRenderer.send("browser:close", tabId),
  onState: relayTo("browser:state"),
  onChord: relayTo("browser:chord"),
  // ADR 0112 HL13: a preview page's Show Source or Reveal, named relative to its token's folder.
  onPreviewFile: relayTo("browser:preview-file"),
});
// ADR 0114 LS14: one snapshot per launcher open, then each visit or retitle as an append.
const browsingHistoryApi = () => ({
  snapshot: () => ipcRenderer.invoke("history:snapshot"),
  onVisit: relayTo("history:visit"),
  clear: () => ipcRenderer.invoke("history:clear"),
  user: (id) => ipcRenderer.invoke("history:user", id),
  forget: (id) => ipcRenderer.invoke("history:forget", id),
});
// ADR 0114 LS17: the renderer names an engine and sends the text; main owns every URL.
const webSuggestApi = () => ({
  query: (engineId, text, queryId) => ipcRenderer.invoke("suggest:query", { engineId, text, queryId }),
  cancel: () => ipcRenderer.send("suggest:cancel"),
});

// The see-through window (macOS): main alone holds the mode, so <html>'s data-window-glass only
// mirrors main's answer, at load and after a change main applied; the page never decides it.
const glassSupported = process.argv.includes("--osionos-window-glass") && location.origin === "app://osionos";
const glassMode = () => ipcRenderer.invoke("win:glass-get");
function showGlass(mode) {
  const mark = () => {
    if (mode === "thin") document.documentElement.setAttribute("data-window-glass", "thin");
    else document.documentElement.removeAttribute("data-window-glass");
  };
  if (document.documentElement) mark();
  else document.addEventListener("DOMContentLoaded", mark, { once: true });
}
const windowGlass = {
  supported: glassSupported,
  get: glassMode,
  set: (mode) => ipcRenderer.invoke("win:glass-set", mode).then((result) => {
    if (result && result.ok) showGlass(result.mode);
    return result;
  }),
};
if (glassSupported) glassMode().then(showGlass);

// The top bar's Update button: main picks the version, asks the user in its own box and re-checks
// the sender on every call (devil ruling 2026-12-17, UP3, UP9).
function updateApi() {
  return {
    check: () => ipcRenderer.invoke("update:check"),
    install: (version) => ipcRenderer.invoke("update:install", version),
    onProgress: (listener) => {
      const relay = (_event, p) => listener({ phase: String(p && p.phase), percent: p && typeof p.percent === "number" ? p.percent : null });
      ipcRenderer.on("update:progress", relay);
      return () => ipcRenderer.removeListener("update:progress", relay);
    },
  };
}

contextBridge.exposeInMainWorld("osionosDesktop", {
  minimize: () => ipcRenderer.send("win:minimize"),
  // Said by the top frame just before it opens a window or an outside link: main gives a machine
  // window, or a private address in the system browser, only to a URL named here (AO69, AO72).
  willOpen: (url) => ipcRenderer.sendSync("win:will-open", url) === true,
  toggleMaximize: () => ipcRenderer.send("win:toggle-maximize"),
  close: () => ipcRenderer.send("win:close"),
  isMaximized: () => ipcRenderer.invoke("win:is-maximized"),
  onMaximizedChange: onState("win:maximized"),
  // macOS: the system draws the window's buttons, so the top bar draws none and leaves their corner.
  nativeWindowButtons: process.argv.includes("--osionos-native-buttons"),
  // The page's zoom, so it can keep the buttons centered in its bar and their corner free at any zoom.
  zoomFactor: () => webFrame.getZoomFactor(),
  placeWindowButtons: (barHeight) => ipcRenderer.send("win:place-buttons", barHeight),
  isFullScreen: () => ipcRenderer.invoke("win:is-fullscreen"),
  onFullScreenChange: onState("win:fullscreen"),
  ...(location.origin === "app://osionos" ? { windowGlass } : {}),
  ...(ptyAllowed ? { pty: localPtyApi() } : {}),
  // Places the terminal view over the panel, or asks main to show it; main decides (ADR 0097). No shell API comes with it.
  ...(filesEdition ? { appDrop: appDropApi(), appHealth: appHealthApi(), systemApps: systemAppsApi(), programs: programsApi(), update: updateApi() } : {}),
  ...(filesEdition ? { onPagesChanged, placeTerminal: (rect) => ipcRenderer.send("terminal:place", rect), showTerminal: () => ipcRenderer.send("terminal:show"), themeTerminal: (theme) => ipcRenderer.send("terminal:theme", theme) } : {}),
  ...(localFolders ? { localFolders: true } : {}),
  // Main filters what a widget's frame may reach (ruling apps-os AO60), so the page may frame them.
  ...(process.argv.includes("--osionos-widget-frames") && location.origin === "app://osionos" ? { widgetFrames: true } : {}),
  ...(webTabAllowed ? { browser: browserApi(), browsingHistory: browsingHistoryApi(), webSuggest: webSuggestApi() } : {}),
});
