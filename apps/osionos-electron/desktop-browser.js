"use strict";
// The web tab's views (ADR 0111): main alone makes, loads, places and closes them; the app's page
// names a tab by id and gets back its state. Nothing exists until the first open (WM1). The
// electron pieces are passed in, so the unit tests run where electron is not installed.

const { readAddress, isBrowsableUrl, fillSearchTemplate } = require("./desktop-browser-url");
const os = require("node:os");
const { openPartition, PARTITION } = require("./desktop-browser-partition");
const { createOwnNetwork } = require("./desktop-browser-network");
const { guardView } = require("./desktop-browser-view");
const { viewBounds } = require("./desktop-view-bounds");
const { HARDENED_EDITIONS } = require("./desktop-guards");
const { createPreviewRegistry } = require("./desktop-browser-preview");
const { createPreviewHandler } = require("./desktop-browser-preview-serve");

// Caveat (WM2): each live view is a renderer process; 3 is the ceiling WM5's 250 MB per simple
// page allows, not a measure of a heavy page. A fourth closes the least recently shown, which
// loses its scroll and anything typed (the app shows its "Load <host>" placeholder, BD14).
const MAX_LIVE = 3;
// Caveat (WM3): a view hidden this long is closed with the same loss; a page the owner left
// playing audio in the background stops too.
const IDLE_MS = 5 * 60 * 1000;
// Caveat: below this a page is unreadable, so a panel squeezed smaller hides the view instead.
const MIN_SIZE = { width: 200, height: 120 };
const TAB_ID = /^[A-Za-z0-9_.:-]{1,128}$/u;
const OFF = { ok: false, reason: "off" };
// WHY (G2-22): a page with no background of its own draws on the view's. Over a see-through main
// window that must stay the web's white, never the desktop behind the window.
const PAGE_BACKGROUND = "#ffffff";

const isTabId = (tabId) => typeof tabId === "string" && TAB_ID.test(tabId);
const liveContents = (tab) => (tab && tab.view && !tab.view.webContents.isDestroyed() ? tab.view.webContents : null);

/** BD6: off with a remote profile, off under no-sandbox, on only in the hardened editions. */
function webTabFor(edition, { remote, noSandbox }) {
  return HARDENED_EDITIONS.has(edition) && !remote && !noSandbox;
}

// BD3: the one place a URL reaches a view, and it is checked here whatever the caller checked. A
// preview passes only with the registry, which only openPreview hands over, and binds it (LP9).
function load(tab, url, previews = null) {
  const wc = liveContents(tab);
  if (!wc || !(isBrowsableUrl(url) || (previews !== null && previews.claim(url, tab.id)))) return false;
  // Only the chain moves now: the reported url follows the committed page (did-navigate), so a
  // load that is still pending, stopped or refused never shows as the tab's address.
  tab.chainUrl = url;
  // The rejection repeats what did-fail-load already reported to the page (or an abort that a
  // newer load caused), so it is not reported twice.
  wc.loadURL(url).catch(() => {});
  return true;
}

function stateOf(tab) {
  const wc = liveContents(tab);
  const history = wc && wc.navigationHistory;
  return {
    tabId: tab.id, url: tab.url, title: tab.title,
    canGoBack: Boolean(history && history.canGoBack()), canGoForward: Boolean(history && history.canGoForward()),
    loading: tab.loading, live: Boolean(wc), problem: tab.problem,
  };
}

function createBrowserTabs({ mainWindow, session, shell, View = null, now = Date.now, timers = globalThis, resolveHost = null, networkInterfaces = os.networkInterfaces, app = null, platform = process.platform, history = null }) {
  const tabs = new Map();
  const network = createOwnNetwork({
    resolveHost: resolveHost || ((host) => session.fromPartition(PARTITION).resolveHost(host)),
    networkInterfaces,
    now,
  });
  let partition = null;
  let browserSession = null;
  let attachedTo = null;
  const previews = createPreviewRegistry({ timers, clearOrigin: (origin) => { if (browserSession) browserSession.clearStorageData({ origin }).catch(() => {}); } });
  const win = () => {
    const w = mainWindow();
    return w && !w.isDestroyed() ? w : null;
  };
  const toPage = (channel, payload) => {
    const w = win();
    if (w && !w.webContents.isDestroyed()) w.webContents.send(channel, payload);
  };
  const report = (tab, patch) => {
    Object.assign(tab, patch);
    if ("url" in patch) tab.chainUrl = patch.url;
    toPage("browser:state", stateOf(tab));
  };
  const tabOf = (contents) => [...tabs.values()].find((tab) => liveContents(tab) === contents);

  // BM4: with no handler Electron hands a site the first client certificate the owner holds. The
  // web tab answers with none; every other window's prompt stays the app's. Once per main: a
  // failed partition retries, and a second listener would answer twice.
  let certificatesRefused = false;
  const refuseClientCertificates = () => {
    if (certificatesRefused) return;
    certificatesRefused = true;
    const electronApp = app || require("electron").app;
    electronApp.on("select-client-certificate", (event, contents, _url, _list, callback) => {
      if (!ownsContents(contents)) return;
      event.preventDefault();
      callback();
    });
    // LP9. Caveat: a crash or a kill skips before-quit; the tokens die with the process, but what a
    // preview left in its origin's storage stays on disk until the partition is next cleared.
    electronApp.on("before-quit", previews.killAll);
  };

  const ensurePartition = () => {
    partition = partition || openPartition({
      session,
      network,
      onReport: (contents, patch) => { const tab = tabOf(contents); if (tab) report(tab, { ...patch, url: contents.getURL() }); },
      preview: {
        serve: createPreviewHandler({ entryOf: previews.entryOf }),
        boundHere: (contents, url) => { const tab = tabOf(contents); return Boolean(tab) && previews.isBoundTo(url, tab.id); },
      },
    }).then((ses) => { browserSession = ses; refuseClientCertificates(); return ses; }, (error) => { partition = null; throw error; });
    return partition;
  };

  const stopIdle = (tab) => {
    if (tab.idle) timers.clearTimeout(tab.idle);
    tab.idle = null;
  };
  const startIdle = (tab) => {
    stopIdle(tab);
    tab.idle = timers.setTimeout(() => retire(tab), IDLE_MS);
  };

  // The view goes; the tab stays, so the app can show its placeholder and open it again.
  function retire(tab, { quiet = false } = {}) {
    stopIdle(tab);
    const view = tab.view;
    if (!view) return;
    tab.view = null;
    tab.shown = false;
    const w = win();
    if (w) w.contentView.removeChildView(view);
    if (!view.webContents.isDestroyed()) view.webContents.close();
    if (!quiet) report(tab, { loading: false });
  }

  function hide(tab) {
    if (!tab.view) return;
    const wasShown = tab.shown;
    tab.shown = false;
    tab.view.setVisible(false);
    const w = win();
    if (w && tab.view.webContents.isFocused()) w.webContents.focus();
    if (wasShown) startIdle(tab);
  }

  function makeRoom(except) {
    const live = [...tabs.values()].filter((tab) => tab !== except && tab.view);
    if (live.length < MAX_LIVE) return;
    live.sort((a, b) => a.lastShown - b.lastShown);
    retire(live[0]);
  }

  function build(tab, w, ses) {
    makeRoom(tab);
    const Ctor = View || require("electron").WebContentsView;
    // BM7: safeDialogs lets the owner stop a page's dialog loop. Not disableDialogs: a router's
    // admin page asks confirm() before a reboot or a reset, and a silent "no" breaks it.
    tab.view = new Ctor({ webPreferences: { session: ses, sandbox: true, contextIsolation: true, nodeIntegration: false, spellcheck: false, webviewTag: false, safeDialogs: true } });
    tab.lastShown = now();
    guardView(tab.view.webContents, {
      chainUrl: () => tab.chainUrl,
      advanceChain: (url) => { tab.chainUrl = url; },
      isOwnNetwork: network.isOwnNetwork,
      load: (url) => load(tab, url),
      report: (patch) => report(tab, patch),
      isShown: () => tab.shown,
      mainContents: () => w.webContents,
      onChord: (chord) => toPage("browser:chord", { tabId: tab.id, chord }),
      onCrash: () => hide(tab), history,
      platform,
    });
    tab.view.setBackgroundColor(PAGE_BACKGROUND);
    tab.view.setVisible(false);
    w.contentView.addChildView(tab.view);
    startIdle(tab);
  }

  // open and search share everything past their own check: one partition, one view, one load.
  async function openUrl(tabId, url, isPreview = false) {
    let ses;
    try {
      ses = await ensurePartition();
    } catch {
      return OFF;
    }
    const w = win();
    if (!w) return OFF;
    if (w !== attachedTo) attach(w);
    const tab = tabs.get(tabId) || { id: tabId, view: null, url: "", chainUrl: "", title: "", loading: false, problem: null, shown: false, lastShown: 0, idle: null };
    tabs.set(tabId, tab);
    if (!tab.view) build(tab, w, ses);
    // Only the owner's own open or search reaches here, so only their names gain the LAN; a page's
    // window.open and a redirect go through load alone and never do. A preview names no host (LP8).
    if (!isPreview) await network.addOwnerHost(new URL(url).hostname);
    return load(tab, url, isPreview ? previews : null) ? { ok: true, url } : OFF;
  }

  async function open(tabId, text) {
    if (!isTabId(tabId)) return OFF;
    const address = readAddress(text);
    return address.url ? openUrl(tabId, address.url) : { ok: false, reason: address.reason };
  }

  // The page hands over the template and the query, never a filled URL, so a compromised page
  // cannot use the search path to reach what open would refuse (BD7).
  async function search(tabId, template, query) {
    if (!isTabId(tabId)) return OFF;
    const url = fillSearchTemplate(template, query);
    return url && isBrowsableUrl(url) ? openUrl(tabId, url) : { ok: false, reason: "refused-template" };
  }

  // LP13: only a URL main minted, into the tab that first opened it.
  async function openPreview(tabId, url) {
    if (!isTabId(tabId)) return OFF;
    const reason = previews.refusalFor(url, tabId);
    return reason ? { ok: false, reason } : openUrl(tabId, url, true);
  }

  function place(tabId, rect) {
    const tab = tabs.get(tabId);
    const w = win();
    if (!tab || !tab.view || !w) return;
    const bounds = rect === null ? null : viewBounds(rect, w.webContents.getZoomFactor(), w.getContentBounds(), MIN_SIZE);
    if (!bounds) { hide(tab); return; }
    stopIdle(tab);
    tab.view.setBounds(bounds);
    tab.view.setVisible(true);
    tab.shown = true;
    tab.lastShown = now();
  }

  function act(tabId, action) {
    const tab = tabs.get(tabId);
    const wc = liveContents(tab);
    if (!wc) return;
    const history = wc.navigationHistory;
    if (action === "back" && history.canGoBack()) history.goBack();
    else if (action === "forward" && history.canGoForward()) history.goForward();
    else if (action === "reload") wc.reload();
    else if (action === "stop") wc.stop();
    else if (action === "external" && isBrowsableUrl(tab.url)) shell.openExternal(tab.url);
    else if (action === "focus" && tab.shown && win() && win().isFocused()) wc.focus();
  }

  function close(tabId) {
    const tab = tabs.get(tabId);
    if (!tab) return;
    retire(tab, { quiet: true });
    tabs.delete(tabId);
    previews.releaseTab(tabId);
  }

  const hideAll = () => { for (const tab of tabs.values()) hide(tab); };

  // BD13: a reload of the app's page, its crash or the window's close leaves no view over it. Done
  // at the first open into each main window: none has a view before that, and a new main window
  // after a close holds none until it is attached again.
  function attach(w) {
    attachedTo = w;
    w.webContents.on("did-start-navigation", (details) => { if (details.isMainFrame && !details.isSameDocument) hideAll(); });
    w.webContents.on("render-process-gone", hideAll);
    w.on("closed", () => {
      for (const tab of tabs.values()) retire(tab, { quiet: true });
      tabs.clear();
      previews.killAll();
      attachedTo = null;
    });
  }

  // Caveat: the views are told apart by their session; a webContents made in the browser
  // partition by anything else would count as a web tab too, and nothing else makes one.
  const ownsContents = (contents) => browserSession !== null && Boolean(contents) && contents.session === browserSession;

  return { open, search, openPreview, mintPreview: previews.mint, reservePreview: previews.reserve, mintPreviewSource: previews.mintSource, place, act, close, ownsContents };
}

/** The contract of 2026-12-14; allowed(event) is the C12 check (main window top frame, app page). */
function registerBrowserIpc(ipcMain, tabs, allowed) {
  ipcMain.handle("browser:open", async (event, tabId, text) => (allowed(event) ? tabs.open(tabId, text) : OFF));
  ipcMain.handle("browser:search", async (event, tabId, template, query) => (allowed(event) ? tabs.search(tabId, template, query) : OFF));
  ipcMain.handle("browser:preview", async (event, tabId, url) => (allowed(event) ? tabs.openPreview(tabId, url) : OFF));
  ipcMain.on("browser:place", (event, tabId, rect) => { if (allowed(event)) tabs.place(tabId, rect); });
  ipcMain.on("browser:act", (event, tabId, action) => { if (allowed(event)) tabs.act(tabId, action); });
  ipcMain.on("browser:close", (event, tabId) => { if (allowed(event)) tabs.close(tabId); });
}

// The web tab (ADR 0111) and its suggestions (ADR 0114 LS18): main's one call; null when the gate is shut (BD6, SB1).
function startWebTab({ edition, remote, noSandbox, ipcMain, allowed, historyDir, profile, ...electron }) {
  if (!webTabFor(edition, { remote, noSandbox })) return null;
  require("./desktop-web-suggest-ipc").startWebSuggest({ ipcMain, allowed });
  const tabs = createBrowserTabs({ ...electron, history: require("./desktop-browsing-history-ipc").startBrowsingHistory({ ipcMain, allowed, historyDir, profile, ...electron }) });
  registerBrowserIpc(ipcMain, tabs, allowed);
  return tabs;
}

module.exports = { startWebTab, createBrowserTabs, registerBrowserIpc, webTabFor, MAX_LIVE, IDLE_MS };
