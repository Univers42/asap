"use strict";
// One tab of the web tab's views (desktop-browser.js): its record in main and the state the app's
// page is told. Apart so an app's views (desktop-app-views.js) read a tab the same way.

const TAB_ID = /^[A-Za-z0-9_.:-]{1,128}$/u;

const isTabId = (tabId) => typeof tabId === "string" && TAB_ID.test(tabId);
const liveContents = (tab) => (tab && tab.view && !tab.view.webContents.isDestroyed() ? tab.view.webContents : null);
// lane: who opened it (the web tab's own, or one app's); paused: its page is frozen while hidden.
const newTab = (tabId) => ({ id: tabId, lane: null, view: null, url: "", chainUrl: "", title: "", loading: false, problem: null, shown: false, paused: false, lastShown: 0, idle: null });

function stateOf(tab) {
  const wc = liveContents(tab);
  const history = wc && wc.navigationHistory;
  return {
    tabId: tab.id, url: tab.url, title: tab.title,
    canGoBack: Boolean(history && history.canGoBack()), canGoForward: Boolean(history && history.canGoForward()),
    loading: tab.loading, live: Boolean(wc), problem: tab.problem,
    // Additive to the contract of 2026-12-14: present only while an app's page is frozen.
    ...(wc && tab.paused ? { paused: true } : {}),
  };
}

module.exports = { isTabId, liveContents, newTab, stateOf };
