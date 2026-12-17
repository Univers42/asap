"use strict";
// An app's views (Apps OS S2, ruling apps-os AO24-AO39), on top of the web tab's
// (desktop-browser.js): the same views, the same pool of at most three live ones, the same guards.
// What an app adds is here. It is opened by its id, never by an address the page hands over. It
// lives in a partition of its own, so two apps share no cookie. The one private address it reaches
// is its recorded one (desktop-app-network.js). As its view hides, a picture of it goes to the
// app's page for the placeholder and its page is frozen. Nothing here runs before the first
// open: no view, no session, no request (AO24). A program the owner chose to open at a web address
// (ruling apps-one-runtime OR7, OR11) is an app too: its address comes from main's own store, never
// from a workspace row, and it lives in a partition of its own scope ("p"), which the sweep of the
// owner's apps never reads.

const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { openPartition, clearPartition } = require("./desktop-browser-partition");
const { createOwnNetwork } = require("./desktop-browser-network");
const { createEndpointNetwork } = require("./desktop-app-network");
const { isTabId, liveContents } = require("./desktop-browser-tab-state");

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;
const SCOPE_LETTER = { user: "u", workspace: "w", program: "p" };
// The page's id for a program's app: "program-" and the first 12 hex of the sha256 of the program's
// id (native/opensAs.mjs programAppId).
const PROGRAM_APP = /^program-[0-9a-f]{12}$/u;
const OFF = { ok: false, reason: "off" };
const GONE = { ok: false, reason: "gone" };
const UNKNOWN_APP = { ok: false, reason: "unknown_app" };
// A program's address is public https by its store's rule, so it is never pinned.
const NO_PIN = { get: () => undefined, set: () => {} };
// Caveat: a lower quality shows blocks around text in the placeholder; a higher one sends more
// than the 300 KB or so a full Retina window costs at 70 over the channel on every hide.
const SNAPSHOT_QUALITY = 70;
// Caveat: a capture of a full window answers in tens of milliseconds (34 ms measured, Mac Retina,
// 2026-12-15); one slower than this on a loaded machine is dropped and the page keeps the picture before.
const CAPTURE_MS = 2000;

/** AO31: the name becomes a folder of the install, so it is built from two UUIDs or not at all. */
function appPartition(scope, appId) {
  const [kind, owner, ...rest] = String(scope).split(":");
  const letter = Object.hasOwn(SCOPE_LETTER, kind) ? SCOPE_LETTER[kind] : null;
  if (!letter || rest.length > 0 || !UUID.test(owner) || typeof appId !== "string" || !UUID.test(appId)) {
    throw new TypeError("an app partition takes a scope and an app id made of UUIDs");
  }
  return `persist:app:${letter}-${owner}:${appId}`;
}

/** The partition of a program's app: the owner's UUID from scope, the store's UUID for its address. */
const programPartition = (scope, partition) => appPartition(`program:${String(scope).split(":")[1]}`, partition);

// Where Chromium keeps a persist: partition (measured, Electron 44.8.0: the name after "persist:",
// percent-encoded, under Partitions).
const partitionDir = (userData, name) => path.join(userData, "Partitions", encodeURIComponent(name.slice("persist:".length)));

// A partition's folder name with its last UUID cut off: what every folder of that scope starts with.
const ZERO_UUID = "00000000-0000-0000-0000-000000000000";
const folderPrefix = (name) => encodeURIComponent(name.slice("persist:".length)).slice(0, -ZERO_UUID.length);

/** The folders under prefix whose UUID the keep list does not name. */
function goneFolders(names, prefix, keptIds) {
  const kept = new Set(keptIds);
  return names.filter((name) => name.startsWith(prefix) && UUID.test(name.slice(prefix.length)) && !kept.has(name.slice(prefix.length)));
}

// AO12, AO28: a hidden page that calls confirm() takes the keyboard on Linux (measured,
// 2026-12-15), so there is no unfrozen grace: the page is frozen as its view hides.
// Caveat: a frozen app gets no updates, runs no timers and plays no audio until it is shown.
async function setLifecycle(wc, state) {
  if (!wc.debugger.isAttached()) wc.debugger.attach("1.3");
  await wc.debugger.sendCommand("Page.setWebLifecycleState", { state });
}

// tabs: the web tab's pool (createBrowserTabs). apps { find(appId), endpointsOf(row), classOf,
// classesOf, ownPorts() }: the owner's rows and the app's own address readers. pinsOf(appId) =>
// { get(endpoint), set(endpoint, word) }. toPage(channel, payload): to the app's window.
// programs { find(appId) } => { origin, partition } or null: the owner's opens-as choices.
function createAppViews({ tabs, session, apps, scope, pinsOf, userData, toPage, programs = null, networkInterfaces = os.networkInterfaces, now = Date.now, files = fs.promises, timers = globalThis }) {
  const lanes = new Map();
  const partitions = new Map();
  let capturing = false;

  // AO30: one capture at a time, never awaited by anything the owner is waiting on. A hide that
  // finds a capture running takes no picture (the page keeps the one before) and freezes at once.
  // A capture that has not answered after CAPTURE_MS is given up, so the freeze never waits on a
  // stuck one. Never rejects.
  async function sendSnapshot(tab) {
    const wc = liveContents(tab);
    if (!wc || capturing) return;
    capturing = true;
    let giveUp;
    try {
      const image = await Promise.race([wc.capturePage(), new Promise((resolve) => { giveUp = timers.setTimeout(resolve, CAPTURE_MS, null); })]);
      if (image && tab.paused && !image.isEmpty()) toPage("browser:snapshot", { tabId: tab.id, jpeg: image.toJPEG(SNAPSHOT_QUALITY) });
    } catch (e) {
      console.error("[desktop] app snapshot:", e?.message ?? e);
    } finally {
      timers.clearTimeout(giveUp);
      capturing = false;
    }
  }

  // Called as a shown view hides, and as a view that was never shown stops loading: opened in
  // the background, it loads its page and is then held like any other hidden one (AO12).
  function onHide(tab) {
    const wc = liveContents(tab);
    if (!wc || tab.paused) return;
    tab.paused = true;
    // The picture first, the freeze after it: a capture wakes a frozen page, whose timers then run
    // on at one a second (measured, Electron 44.8.0, 2026-12-16, test/smoke/app-views-smoke.cjs).
    // A page that cannot be frozen is closed instead: a hidden page left running is what AO12 forbids.
    sendSnapshot(tab)
      .then(() => (tab.paused && liveContents(tab) === wc ? setLifecycle(wc, "frozen") : null))
      .then(() => tabs.lanes.report(tab), () => tabs.lanes.retire(tab.lane));
  }

  function onShow(tab) {
    const wc = liveContents(tab);
    if (!wc || !tab.paused) return null;
    tab.paused = false;
    return setLifecycle(wc, "active").then(() => tabs.lanes.report(tab), () => tabs.lanes.retire(tab.lane));
  }

  // One hardened session per partition name, opened once; its filters follow the lane in use, so
  // an app whose address changed gets the new rule on the session it already had.
  function sessionOf(name, rules) {
    const entry = partitions.get(name) || { ready: null, rules };
    partitions.set(name, entry);
    entry.rules = rules;
    entry.ready ||= openPartition({
      session, name, onReport: tabs.lanes.onReport,
      filters: { cancels: (details) => entry.rules.cancels(details), withholds: (details) => entry.rules.withholds(details) },
    }).then((ses) => { tabs.lanes.adopt(ses); return ses; }, (error) => { entry.ready = null; throw error; });
    return entry.ready;
  }

  // A program's lane carries its partition's name (a new address is a new partition) and its home,
  // which the page is told so it shows the program's name at home and the address elsewhere (OR7).
  function laneOf(appId, endpoints, program = null) {
    const name = program ? program.name : appPartition(scope, appId);
    const key = [name, ...endpoints.map((endpoint) => `${endpoint.origin} ${endpoint.network}`)].join("\n");
    const known = lanes.get(appId);
    if (known && known.key === key) return known;
    if (known) tabs.lanes.retire(known);
    const resolveHost = (host) => session.fromPartition(name).resolveHost(host);
    const rules = createEndpointNetwork({
      endpoints, classOf: apps.classOf, classesOf: apps.classesOf, pin: program ? NO_PIN : pinsOf(appId), ownPorts: apps.ownPorts, onReport: tabs.lanes.onReport,
      resolve: async (host) => ((await resolveHost(host))?.endpoints ?? []).map((endpoint) => endpoint.address),
      base: createOwnNetwork({ resolveHost, networkInterfaces, now }),
    });
    const lane = { key, appId, ...(program ? { homeOrigin: program.origin } : {}), session: () => sessionOf(name, rules), admit: async (_url, tab) => onShow(tab), hooks: { isOwnNetwork: () => false, mayMove: rules.mayMove, silentWhenHidden: true }, onHide, onShow };
    lanes.set(appId, lane);
    return lane;
  }

  // OR11: the owner's own choice, read from main's store; a workspace row is never asked.
  async function openProgram(tabId, appId) {
    const chosen = await programs?.find(appId);
    if (!chosen) return UNKNOWN_APP;
    const home = { id: "home", url: `${chosen.origin}/`, origin: chosen.origin, network: "public" };
    return tabs.lanes.open(tabId, home.url, laneOf(appId, [home], { name: programPartition(scope, chosen.partition), origin: chosen.origin }));
  }

  /** Opens the app's first recorded address in the tab. The page names the app, never an address. */
  async function open(tabId, appId) {
    if (isTabId(tabId) && typeof appId === "string" && PROGRAM_APP.test(appId)) return openProgram(tabId, appId);
    if (!isTabId(tabId) || typeof appId !== "string" || !UUID.test(appId)) return OFF;
    const row = apps.find(appId);
    const endpoints = row ? apps.endpointsOf(row) : [];
    // ponytail: the first address, always; pick the first one that answers once an app has two (S1's health list knows).
    return endpoints.length > 0 ? tabs.lanes.open(tabId, endpoints[0].url, laneOf(appId, endpoints)) : GONE;
  }

  // The view closes first so its page cannot write again while the partition empties.
  // Answers whether this run holds a session for the partition.
  async function emptyPartition(appId, name) {
    const lane = lanes.get(appId);
    if (lane) tabs.lanes.retire(lane);
    lanes.delete(appId);
    const ses = await partitions.get(name)?.ready?.catch(() => null);
    if (ses) await clearPartition(ses);
    return Boolean(ses);
  }

  async function dropPartition(appId, name) {
    await emptyPartition(appId, name);
    // Caveat: Chromium may write the folder back while this run lives; sweep() removes it at the next start.
    await files.rm(partitionDir(userData, name), { recursive: true, force: true });
  }

  const programName = (appId, partition) => {
    if (typeof appId !== "string" || !PROGRAM_APP.test(appId)) throw new TypeError("a program's app id is program- and 12 hex");
    return programPartition(scope, partition);
  };

  /** AO39: the app is gone, so are its views and everything it stored on this device. */
  const forget = async (appId) => dropPartition(appId, appPartition(scope, appId));

  /** AO39, OR15: the owner forgot the program's address or chose the program; what it stored goes, folder too. */
  const forgetProgram = async (appId, partition) => dropPartition(appId, programName(appId, partition));

  /**
   * OR11: the owner moved the program's address. The partition and its session stay (a session cannot be
   * torn down, so a new one per address would pile up); what the old address stored is emptied in place.
   * A partition no session holds in this run has nothing live to empty, and its folder goes instead.
   */
  async function clearProgram(appId, partition) {
    const name = programName(appId, partition);
    if (!(await emptyPartition(appId, name))) await files.rm(partitionDir(userData, name), { recursive: true, force: true });
  }

  /**
   * At start, before any app session exists: drops the folder of every app of this scope that is gone,
   * and, when the opens-as store's partitions are given, of every program partition it no longer names.
   */
  async function sweep(appIds, programPartitions = null) {
    const names = await files.readdir(path.join(userData, "Partitions")).catch(() => []);
    const gone = goneFolders(names, folderPrefix(appPartition(scope, ZERO_UUID)), appIds);
    if (programPartitions) gone.push(...goneFolders(names, folderPrefix(programPartition(scope, ZERO_UUID)), programPartitions));
    await Promise.all(gone.map((name) => files.rm(path.join(userData, "Partitions", name), { recursive: true, force: true })));
    return gone.length;
  }

  return { open, forget, forgetProgram, clearProgram, sweep };
}

/** The app's door, behind the C12 check like every other channel (AO35). Place, act and close are the web tab's. */
function registerAppViewsIpc(ipcMain, views, allowed) {
  ipcMain.handle("apps:open", async (event, tabId, appId) => (allowed(event) ? views.open(tabId, appId) : OFF));
}

// Main's one call (the files edition makes it once the window exists). apps adds rows() and
// onWritten(listener) to createAppViews' readers; window(): the app's window or null. With no
// health service the pins of named addresses last for this run only.
async function startAppViews({ tabs, session, ipcMain, allowed, window, apps, scope, pinsOf = null, userData, programs = null }) {
  const runPins = new Map();
  const views = createAppViews({
    tabs, session, scope, userData, programs,
    apps: { ...apps, find: (appId) => apps.rows().find((row) => row._id === appId) ?? null },
    pinsOf: pinsOf || ((appId) => ({ get: (endpoint) => runPins.get(`${appId} ${endpoint.id}`), set: (endpoint, word) => runPins.set(`${appId} ${endpoint.id}`, word) })),
    toPage: (channel, payload) => {
      const win = window();
      if (win && !win.isDestroyed()) win.webContents.send(channel, payload);
    },
  });
  const failed = (what) => (e) => console.error(`[desktop] app views, ${what}:`, e?.message ?? e);
  // The opens-as store answers [] without loading anything when the owner never chose an address;
  // a store that cannot be read answers null, and then no program folder is touched.
  // Caveat: a store set aside as corrupt reads as empty, so every program's stored logins go at that
  // start; the set-aside file keeps the addresses, and a choice made after it mints a new partition, so
  // none of the set-aside file's partitions is used again.
  const unread = (e) => { failed("program partitions")(e); return null; };
  const programPartitions = programs?.partitions ? await Promise.resolve().then(() => programs.partitions()).catch(unread) : null;
  await views.sweep(apps.rows().map((row) => row._id), programPartitions).catch(failed("sweep"));
  // An address that moved needs nothing here: the next open reads the row again and changes lane.
  apps.onWritten(({ row, change }) => { if (change === "removed") views.forget(row._id).catch(failed("forget")); });
  registerAppViewsIpc(ipcMain, views, allowed);
  return views;
}

module.exports = { createAppViews, registerAppViewsIpc, startAppViews, appPartition, programPartition, partitionDir, PROGRAM_APP, SNAPSHOT_QUALITY, CAPTURE_MS };
