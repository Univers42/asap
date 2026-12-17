"use strict";
// Stand-ins for the electron pieces the web tab touches: a session, a WebContentsView and the main
// window, each recording what main did to it. electron is not installed where the unit tests run.

const { EventEmitter } = require("node:events");

function fakeSession(proxy = "DIRECT") {
  const ses = {
    handlers: {}, events: {}, proxies: [], spell: true, schemes: {}, cleared: [], wiped: [],
    protocol: {
      handle: (scheme, fn) => { ses.schemes[scheme] = fn; },
      isProtocolHandled: (scheme) => scheme in ses.schemes,
    },
    clearStorageData: async (options) => { ses.cleared.push(options); ses.wiped.push("clearStorageData"); },
    clearCache: async () => { ses.wiped.push("clearCache"); },
    clearCodeCaches: async () => { ses.wiped.push("clearCodeCaches"); },
    clearAuthCache: async () => { ses.wiped.push("clearAuthCache"); },
    clearHostResolverCache: async () => { ses.wiped.push("clearHostResolverCache"); },
    closeAllConnections: async () => { ses.wiped.push("closeAllConnections"); },
    setPermissionRequestHandler: (fn) => { ses.handlers.request = fn; },
    setPermissionCheckHandler: (fn) => { ses.handlers.check = fn; },
    setDevicePermissionHandler: (fn) => { ses.handlers.device = fn; },
    setSpellCheckerEnabled: (on) => { ses.spell = on; },
    on: (name, fn) => { ses.events[name] = fn; },
    resolveProxy: async () => proxy,
    setProxy: async (config) => { ses.proxies.push(config); },
    webRequest: {
      onBeforeRequest: (fn) => { ses.handlers.beforeRequest = fn; },
      onHeadersReceived: (fn) => { ses.handlers.headersReceived = fn; },
    },
  };
  return ses;
}

function fakeContents(session = null) {
  const wc = new EventEmitter();
  const history = { back: 0, forward: 0, canGoBack: () => true, canGoForward: () => false, goBack: () => { history.back += 1; }, goForward: () => { history.forward += 1; } };
  Object.assign(wc, {
    session, loads: [], sent: [], closed: false, focused: false, reloads: 0, stops: 0, openHandler: null, url: "", title: "",
    navigationHistory: history,
    // A load commits at once unless a test sets commits to false to hold it pending.
    commits: true,
    loadURL(url) {
      wc.loads.push(url);
      if (wc.commits) { wc.url = url; wc.emit("did-navigate", {}, url); }
      return Promise.resolve();
    },
    setWindowOpenHandler(fn) { wc.openHandler = fn; },
    isDestroyed: () => wc.closed,
    close() { wc.closed = true; },
    focus() { wc.focused = true; },
    isFocused: () => wc.focused,
    getURL: () => wc.url,
    getTitle: () => wc.title,
    reload() { wc.reloads += 1; },
    stop() { wc.stops += 1; },
    send(channel, payload) { wc.sent.push({ channel, payload }); },
    getZoomFactor: () => 1,
    webrtcPolicy: null,
    setWebRTCIPHandlingPolicy(policy) { wc.webrtcPolicy = policy; },
  });
  return wc;
}

// An electron event: the fields a handler reads plus a record of preventDefault.
const fakeEvent = (fields = {}) => ({ ...fields, prevented: false, preventDefault() { this.prevented = true; } });

function fakeViewClass() {
  const made = [];
  class View {
    constructor(options) {
      this.options = options;
      this.webContents = fakeContents(options.webPreferences.session);
      this.visible = null;
      this.bounds = null;
      made.push(this);
    }
    setVisible(visible) { this.visible = visible; }
    setBackgroundColor(color) { this.background = color; }
    setBounds(bounds) { this.bounds = bounds; }
  }
  return { View, made };
}

function fakeWindow() {
  const win = new EventEmitter();
  const children = [];
  Object.assign(win, {
    webContents: fakeContents(), focusedWindow: true, destroyed: false, children,
    contentView: { addChildView: (view) => children.push(view), removeChildView: (view) => children.splice(children.indexOf(view), 1) },
    getContentBounds: () => ({ x: 0, y: 0, width: 1200, height: 800 }),
    isFocused: () => win.focusedWindow,
    isDestroyed: () => win.destroyed,
  });
  return win;
}

module.exports = { fakeSession, fakeContents, fakeEvent, fakeViewClass, fakeWindow };
