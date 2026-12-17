"use strict";
// The web tab's pool with an app-views layer on it, over fake electron pieces: one fake session
// per partition name, a debugger and a capture on every view, and rows the test controls.

const { EventEmitter } = require("node:events");
const { createBrowserTabs } = require("../../desktop-browser");
const { createAppViews } = require("../../desktop-app-views");
const { fakeSession, fakeViewClass, fakeWindow } = require("./fake-browser");
const { createFakeClock } = require("./fake-clock");

const OWNER = "11111111-1111-4111-8111-111111111111";
const SCOPE = `user:${OWNER}`;
const idOf = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const CLASS_OF = (address) => {
  if (address === "127.0.0.1" || address === "::1") return "loopback";
  if (/^(10\.|192\.168\.)/u.test(address)) return "lan";
  if (address.startsWith("100.64.")) return "tailnet";
  return address === "0.0.0.0" ? null : "public";
};
const classesOf = (addresses) => {
  const seen = new Set();
  for (const address of addresses) {
    const one = CLASS_OF(address);
    if (one === null) return null;
    seen.add(one);
  }
  return [...seen].sort().join("+");
};
const endpoint = (url, network, id = "e1") => ({ id, url, origin: new URL(url).origin, network });

// The debugger and the capture a real WebContents has, recording what was asked of them.
function arm(view, { freezeFails = () => false, picture = () => ({ isEmpty: () => false, toJPEG: (quality) => Buffer.from(`jpeg@${quality}`) }) } = {}) {
  const wc = view.webContents;
  wc.lifecycle = [];
  wc.captures = 0;
  let attached = false;
  wc.debugger = {
    isAttached: () => attached,
    attach: () => { attached = true; },
    sendCommand: async (method, params) => {
      if (freezeFails()) throw new Error("no debugger");
      wc.lifecycle.push(`${method}:${params.state}`);
    },
  };
  wc.capturePage = async () => { wc.captures += 1; wc.lifecycle.push("capture"); return picture(); };
}

// programs: appId -> { programId, origin, partition }, the owner's opens-as choices (native/opensAs.mjs).
function appWorld({ rows = [], hosts = {}, ownPorts = () => [], userData = "/nowhere", files, freezeFails, picture, history = null, programs = new Map() } = {}) {
  const sessions = new Map();
  const win = fakeWindow();
  const { View, made } = fakeViewClass();
  class ArmedView extends View {
    constructor(options) { super(options); arm(this, { freezeFails, picture }); }
  }
  const clock = createFakeClock(1000);
  const app = new EventEmitter();
  const resolveHost = async (host) => {
    if (!(host in hosts)) throw new Error("ERR_NAME_NOT_RESOLVED");
    return { endpoints: hosts[host].map((address) => ({ address })) };
  };
  // stored: what a page wrote ("cookie", "localStorage", "indexedDB", "cache"); the clears empty it as Electron's do.
  const sessionFor = () => {
    const ses = Object.assign(fakeSession(), { resolveHost, cache: 0, stored: new Set() });
    const { clearStorageData, clearCache } = ses;
    ses.clearStorageData = async (options) => {
      await clearStorageData(options);
      for (const kind of ["cookie", "localStorage", "indexedDB"]) ses.stored.delete(kind);
    };
    ses.clearCache = async () => {
      await clearCache();
      ses.cache += 1;
      ses.stored.delete("cache");
    };
    return ses;
  };
  const session = {
    fromPartition: (name) => {
      if (!sessions.has(name)) sessions.set(name, sessionFor());
      return sessions.get(name);
    },
  };
  const tabs = createBrowserTabs({ mainWindow: () => win, session, shell: { openExternal: () => {} }, View: ArmedView, now: clock.now, timers: clock, resolveHost, networkInterfaces: () => ({}), app, platform: "linux", history });
  const pins = new Map();
  const table = [...rows];
  const views = createAppViews({
    tabs, session, scope: SCOPE, userData, files, networkInterfaces: () => ({}), now: clock.now, timers: clock,
    apps: { find: (appId) => table.find((row) => row._id === appId) ?? null, endpointsOf: (row) => row.endpoints, classOf: CLASS_OF, classesOf, ownPorts },
    pinsOf: (appId) => ({ get: (at) => pins.get(`${appId} ${at.id}`), set: (at, word) => pins.set(`${appId} ${at.id}`, word) }),
    toPage: (channel, payload) => win.webContents.send(channel, payload),
    programs: { find: async (appId) => programs.get(appId) ?? null },
  });
  const sent = (channel) => win.webContents.sent.filter((m) => m.channel === channel).map((m) => m.payload);
  return { sessions, sessionFor, hosts, win, made, clock, app, tabs, views, pins, table, programs, sent };
}

module.exports = { appWorld, endpoint, idOf, OWNER, SCOPE, CLASS_OF, classesOf };
