"use strict";
// The web tab's doors (ADR 0111): the BD6 gate that decides whether main offers it at all, and the
// IPC channels the app's page reaches it by, each behind the C12 allowed(event) check.

const { HARDENED_EDITIONS } = require("./desktop-guards");
const { createBrowserTabs, OFF } = require("./desktop-browser");

/** BD6: off with a remote profile, off under no-sandbox, on only in the hardened editions. */
function webTabFor(edition, { remote, noSandbox }) {
  return HARDENED_EDITIONS.has(edition) && !remote && !noSandbox;
}

/** The contract of 2026-12-14; allowed(event) is the C12 check (main window top frame, app page). */
function registerBrowserIpc(ipcMain, tabs, allowed) {
  ipcMain.handle("browser:open", async (event, tabId, text) => (allowed(event) ? tabs.open(tabId, text) : OFF));
  ipcMain.handle("browser:open-link", async (event, tabId, fromTabId, url) => (allowed(event) ? tabs.openLink(tabId, fromTabId, url) : OFF));
  ipcMain.handle("browser:search", async (event, tabId, template, query) => (allowed(event) ? tabs.search(tabId, template, query) : OFF));
  ipcMain.handle("browser:preview", async (event, tabId, url, options) => (allowed(event) ? tabs.openPreview(tabId, url, { live: options?.live === true }) : OFF));
  ipcMain.handle("browser:preview-refresh", async (event, tabId) => allowed(event) && tabs.refreshPreview(tabId));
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

module.exports = { startWebTab, registerBrowserIpc, webTabFor };
