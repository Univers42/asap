"use strict";
// One tab of the web tab's views (desktop-browser.js): its record in main and the state the app's
// page is told. Apart so an app's views (desktop-app-views.js) read a tab the same way.

const TAB_ID = /^[A-Za-z0-9_.:-]{1,128}$/u;

const isTabId = (tabId) => typeof tabId === "string" && TAB_ID.test(tabId);
const liveContents = (tab) => (tab && tab.view && !tab.view.webContents.isDestroyed() ? tab.view.webContents : null);
// lane: who opened it (the web tab's own, or one app's); paused: its page is frozen while hidden;
// asked: the address of a load the filter cancelled for a lost name, kept for the reload.
const newTab = (tabId) => ({ id: tabId, lane: null, view: null, url: "", chainUrl: "", title: "", loading: false, problem: null, shown: false, paused: false, lastShown: 0, idle: null, retired: null, retires: 0, asked: null });

// WR-1 (ruling 2026-12-16): main says why it closed a view ("idle" or "room"), whether the view was
// on screen then, and which close this is, so the page loads the address again only for a tab its
// owner comes back to, once per close. A close with no reason (the tab's own, an app's) says nothing.
function noteRetired(tab, why) {
  tab.retires += why ? 1 : 0;
  tab.retired = why ? { why, wasShown: tab.shown, n: tab.retires } : null;
}

function stateOf(tab) {
  const wc = liveContents(tab);
  const history = wc && wc.navigationHistory;
  return {
    tabId: tab.id, url: tab.url, title: tab.title,
    canGoBack: Boolean(history && history.canGoBack()), canGoForward: Boolean(history && history.canGoForward()),
    loading: tab.loading, live: Boolean(wc), problem: tab.problem,
    // Additive to the contract of 2026-12-14: present only while an app's page is frozen.
    ...(wc && tab.paused ? { paused: true } : {}),
    // Additive, 2026-12-16: present only while the view is closed for idleness or room.
    ...(!wc && tab.retired ? { retired: tab.retired } : {}),
    // Additive, 2026-12-17: present only on a program's app, so the page names it at home (OR7).
    ...(tab.lane?.homeOrigin ? { homeOrigin: tab.lane.homeOrigin } : {}),
  };
}

module.exports = { isTabId, liveContents, newTab, noteRetired, stateOf };
