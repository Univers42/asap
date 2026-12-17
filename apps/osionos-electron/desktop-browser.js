"use strict";
// The web tab's views (ADR 0111): main alone makes, loads, places and closes them; the app's page
// names a tab by id and gets back its state. Nothing exists until the first open (WM1). The
// electron pieces are passed in, so the unit tests run where electron is not installed.

const { readAddress, isBrowsableUrl, fillSearchTemplate } = require("./desktop-browser-url");
const os = require("node:os");
const { openPartition, PARTITION } = require("./desktop-browser-partition");
const { createOwnNetwork } = require("./desktop-browser-network");
const { guardView } = require("./desktop-browser-view");
const { isTabId, liveContents, newTab, noteRetired, stateOf } = require("./desktop-browser-tab-state");
const { viewBounds } = require("./desktop-view-bounds");
const { createPreviewRegistry } = require("./desktop-browser-preview");
const { previewServers } = require("./desktop-browser-preview-serve");
const { createPreviewLive } = require("./desktop-preview-live");
const { createPageMenu } = require("./desktop-page-menu");
const { appHooksOnce } = require("./desktop-browser-app-hooks");
const { createOneShotGrants } = require("./desktop-one-shot");

// Caveat (WM2): each live view is a renderer process; 3 is the ceiling WM5's 250 MB per simple
// page allows, not a measure of a heavy page. A fourth closes the least recently shown, which
// loses its scroll and anything typed (the app shows its "Load <host>" placeholder, BD14).
const MAX_LIVE = 3;
// Caveat (WM3): a view hidden this long is closed with the same loss; a page the owner left
// playing audio in the background stops too. An app's view keeps 5 minutes (ADR 0119 AO27); a web
// tab's is kept 15 (WR-6): at 5 an article's place or a half-filled form was gone after ordinary
// work. Not 30 (WR-8): three heavy pages hidden for 10 minutes on the owner's Mac held 3.5 GB in 31
// processes and one of them 4.4 % of a core, over the 1.5 GB and 2 % the longer stay was allowed.
const IDLE_MS = 5 * 60 * 1000;
const WEB_IDLE_MS = 15 * 60 * 1000;
// Caveat: below this a page is unreadable, so a panel squeezed smaller hides the view instead.
const MIN_SIZE = { width: 200, height: 120 };
const OFF = { ok: false, reason: "off" };
// WHY (G2-22): a page with no background of its own draws on the view's. Over a see-through main
// window that must stay the web's white, never the desktop behind the window.
const PAGE_BACKGROUND = "#ffffff";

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

function createBrowserTabs({ mainWindow, session, shell, View = null, now = Date.now, timers = globalThis, resolveHost = null, networkInterfaces = os.networkInterfaces, app = null, platform = process.platform, history = null, watch, ui = null }) {
  const tabs = new Map();
  const network = createOwnNetwork({
    resolveHost: resolveHost || ((host) => session.fromPartition(PARTITION).resolveHost(host)),
    networkInterfaces,
    now,
  });
  let partition = null;
  let browserSession = null;
  // Every session a view of this pool lives in: the web tab's, and one per app (ruling apps-os AO32).
  const owned = new Set();
  const adopt = (ses) => { owned.add(ses); refuseClientCertificates(); };
  // A lane is who opens a tab: its session, what an opened address is granted, the guards' network hooks, and what happens as its view hides and shows.
  const webLane = { session: () => ensurePartition(), admit: (url) => network.addOwnerHost(new URL(url).hostname), hooks: { isOwnNetwork: network.isOwnNetwork, history } };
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
    if (patch.problem === null) tab.asked = null;
    if ("url" in patch) tab.chainUrl = patch.url;
    toPage("browser:state", stateOf(tab));
  };
  const tabOf = (contents) => [...tabs.values()].find((tab) => liveContents(tab) === contents);
  const onReport = (contents, patch) => { const tab = tabOf(contents); if (tab) report(tab, { ...patch, url: contents.getURL() }); };
  // ADR 0112 HL6-HL12: a preview's reload goes through the live pace; a web page's straight to its view.
  const live = createPreviewLive({ previews, contentsOf: liveContents, timers, now, watch });
  const reloadTab = (tab) => { if (live.reload(tab)) return; if (tab.asked && tab.problem?.retryable) load(tab, tab.asked); else liveContents(tab)?.reload(); };
  const electronUi = ui || { get Menu() { return require("electron").Menu; }, get clipboard() { return require("electron").clipboard; }, get dialog() { return require("electron").dialog; } };
  // The page menu's one-shot grants (WM1, WM6): a link it offered to open, a save it started.
  const links = createOneShotGrants({ now });
  const saves = createOneShotGrants({ now });
  const menu = createPageMenu({ previews, ui: electronUi, toPage, reload: reloadTab, win, isWebLane: (tab) => tab.lane === webLane, isOwnNetwork: network.isOwnNetwork, saves, links, shell });

  const refuseClientCertificates = appHooksOnce({ app, ownsContents: (contents) => ownsContents(contents), killPreviews: () => previews.killAll() });

  const ensurePartition = () => {
    partition = partition || openPartition({
      session,
      network,
      onReport,
      saves,
      preview: {
        ...previewServers({ entryOf: previews.entryOf }),
        boundHere: (contents, url) => { const tab = tabOf(contents); return Boolean(tab) && previews.isBoundTo(url, tab.id); },
      },
    }).then((ses) => { browserSession = ses; adopt(ses); return ses; }, (error) => { partition = null; throw error; });
    return partition;
  };

  const stopIdle = (tab) => { if (tab.idle) timers.clearTimeout(tab.idle); tab.idle = null; };
  const startIdle = (tab) => { stopIdle(tab); tab.idle = timers.setTimeout(() => retire(tab, { why: "idle" }), tab.lane === webLane ? WEB_IDLE_MS : IDLE_MS); };

  // The view goes; the tab stays, so the app can show its placeholder and open it again.
  function retire(tab, { quiet = false, why = null } = {}) {
    stopIdle(tab);
    const view = tab.view;
    if (!view) return;
    noteRetired(tab, why);
    tab.view = null;
    tab.shown = tab.paused = false;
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
    if (!wasShown) return;
    startIdle(tab);
    tab.lane.onHide?.(tab);
  }

  function makeRoom(except) {
    const live = [...tabs.values()].filter((tab) => tab !== except && tab.view);
    if (live.length < MAX_LIVE) return;
    live.sort((a, b) => a.lastShown - b.lastShown);
    retire(live[0], { why: "room" });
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
      ...tab.lane.hooks,
      load: (url) => load(tab, url),
      report: (patch) => { report(tab, patch); if (patch.loading === false && !tab.shown) tab.lane.onHide?.(tab); },
      isShown: () => tab.shown,
      mainContents: () => w.webContents,
      onChord: (chord) => toPage("browser:chord", { tabId: tab.id, chord }),
      onCrash: () => hide(tab),
      platform,
    });
    menu.attach(tab, tab.view.webContents);
    tab.view.setBackgroundColor(PAGE_BACKGROUND);
    tab.view.setVisible(false);
    w.contentView.addChildView(tab.view);
    startIdle(tab);
  }

  // open and search share everything past their own check: one partition, one view, one load.
  async function openUrl(tabId, url, isPreview = false, lane = webLane, admit = true) {
    let ses;
    try {
      ses = await lane.session();
    } catch {
      return OFF;
    }
    const w = win();
    if (!w) return OFF;
    if (w !== attachedTo) attach(w);
    const tab = tabs.get(tabId) || newTab(tabId);
    tabs.set(tabId, tab);
    // A tab another lane opens starts from a fresh view: no page crosses from one session's rules to another's.
    if (tab.lane !== lane) retire(tab, { quiet: true });
    tab.lane = lane;
    if (!tab.view) build(tab, w, ses);
    // Only the owner's own open or search reaches here, so only their names gain the LAN; a page's
    // window.open and a redirect go through load alone and never do. A preview names no host (LP8).
    if (!isPreview && admit) await lane.admit(url, tab);
    // Another lane may have taken the tab during the wait: its view is not this lane's to load.
    return tab.lane === lane && load(tab, url, isPreview ? previews : null) ? { ok: true, url } : OFF;
  }

  // WM1, WM3: a link the page menu offered opens in a new web tab as the page's own window.open
  // would: only with the grant main made for it, and its host never joins the owner's network.
  async function openLink(tabId, fromTabId, url) {
    if (!isTabId(tabId) || !links.take(fromTabId, url)) return OFF;
    return openUrl(tabId, url, false, webLane, false);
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
  // HL8: { live: true } follows the token's files on disk until the tab closes.
  async function openPreview(tabId, url, options = null) {
    if (!isTabId(tabId)) return OFF;
    const reason = previews.refusalFor(url, tabId);
    if (reason) return { ok: false, reason };
    const answer = await openUrl(tabId, url, true);
    if (answer.ok && options?.live === true) live.follow(tabs.get(tabId), url);
    else if (answer.ok) live.forget(tabId);
    return answer;
  }

  // HL5: the page names the tab only; the token comes from the tab's own address.
  const refreshPreview = (tabId) => isTabId(tabId) && tabs.has(tabId) && live.reload(tabs.get(tabId));

  function place(tabId, rect) {
    const tab = tabs.get(tabId);
    const w = win();
    if (!tab || !tab.view || !w) return;
    const bounds = rect === null ? null : viewBounds(rect, w.webContents.getZoomFactor(), w.getContentBounds(), MIN_SIZE);
    if (!bounds) { hide(tab); return; }
    stopIdle(tab);
    tab.view.setBounds(bounds);
    tab.view.setVisible(true);
    if (!tab.shown) tab.lane.onShow?.(tab);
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
    else if (action === "reload") reloadTab(tab);
    else if (action === "stop") wc.stop();
    else if (action === "external" && isBrowsableUrl(tab.url)) shell.openExternal(tab.url);
    else if (action === "focus" && tab.shown && win() && win().isFocused()) wc.focus();
  }

  function close(tabId) {
    const tab = tabs.get(tabId);
    if (!tab) return;
    retire(tab, { quiet: true });
    live.forget(tabId);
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
      for (const tab of tabs.values()) { retire(tab, { quiet: true }); live.forget(tab.id); }
      tabs.clear();
      previews.killAll();
      attachedTo = null;
    });
  }

  // Caveat: the views are told apart by their session; a webContents made in one of these
  // partitions by anything else would count as a view of the pool too, and nothing else makes one.
  const ownsContents = (contents) => Boolean(contents) && owned.has(contents.session);
  // An app's door (desktop-app-views.js): its own lane into the same views, pool and guards.
  const lanes = {
    open: (tabId, url, lane) => (isTabId(tabId) && isBrowsableUrl(url) ? openUrl(tabId, url, false, lane) : OFF),
    retire: (lane) => { for (const tab of tabs.values()) if (tab.lane === lane) retire(tab); },
    report: (tab, patch = {}) => { if (tabs.get(tab.id) === tab) report(tab, patch); }, adopt, onReport,
  };

  return { open, openLink, search, openPreview, refreshPreview, mintPreview: previews.mint, reservePreview: previews.reserve, mintPreviewSource: previews.mintSource, machineSaved: live.saved, place, act, close, ownsContents, lanes };
}

module.exports = { createBrowserTabs, OFF, MAX_LIVE, IDLE_MS, WEB_IDLE_MS };
