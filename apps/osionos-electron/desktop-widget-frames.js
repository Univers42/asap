"use strict";
// What a widget's frame may reach from the app's own window (ruling apps-os AO60). A widget is a
// page of someone else's, framed inside the app's page, so it runs in the app's own session: the
// one that reaches the router and the local API on loopback. Nothing a widget frame asks for,
// nor anything asked from inside it, may go to this machine or the owner's network. A page's
// embed block frames someone else's page the same way and carries the same name (AO83).
//
// A widget frame is known by the name its <iframe> carries when it is created, read once. The
// framed page can rename itself afterwards (window.name), so the name is never read again: the
// frame is remembered by its place in the frame tree, which the page cannot change (measured on
// Electron 44: a renamed frame and the frames it creates keep resolving to the same node).
//
// A service worker or a shared worker asks with no frame at all (measured: both reached a private
// target past a filter that looked at frames only). Such a request names the origin that issued
// it, so every origin a widget's frames have gone to is remembered, from the moment the move
// starts (a service worker answers a frame's load before any request is seen), and a frameless
// request from one of them is a widget's.
//
// Caveat: the mark is set by the app's own page. A frame that page creates without the name (the
// terminal, the files view, a first-party app) is not a widget and is not filtered here; but a
// worker of a public origin that is also a widget's is filtered for both, as they share it.
// Caveat: origins are remembered until the app quits and are not stored. A service worker left by
// a widget of an earlier run is unknown until a widget frame goes to its origin again; it runs
// unknown only if something wakes it with no page of its origin open, and a push or a background
// sync need a permission this session does not give.
// Caveat: as for a web tab (desktop-browser-partition.js), the name is resolved here and again by
// Chromium to connect; an answer that changes in between gets one request out, and only its
// response is withheld, and only when Electron names the address it came from (a cached or
// proxied answer names none and passes). WebRTC and WebTransport never pass webRequest.

const { createOwnNetwork } = require("./desktop-browser-network");
const { networkHostOf } = require("./desktop-browser-partition");
const { openedByTopFrame } = require("./desktop-guards");

const WIDGET_FRAME_NAME = "osio-widget";
// Only these reach the network; the app's own app:// pages and assets never enter the filter.
const NETWORK_URLS = ["http://*/*", "https://*/*", "ws://*/*", "wss://*/*"];

const isGone = (frame) => {
  try {
    return frame.isDestroyed();
  } catch {
    return true;
  }
};

// How many origins are remembered. A widget can walk its frames through as many names as it
// likes; past this count every web origin's frameless request is taken for a widget's, so the
// memory stays bounded and nothing is let through for it.
// Caveat: both ways it fails closed, at someone else's cost. Past the count, the workers of every
// public framed page lose this machine and the owner's network until the app restarts. And one
// frame is enough for one origin: a widget that frames a page of an origin makes that origin's
// workers a widget's, an embed of the same origin included (ruling apps-os AO81).
// An origin on this machine or the owner's network, as written, is never remembered and never
// covered past the count (AO92): a widget's frame cannot load there (its request is cancelled),
// so no widget's worker can exist at it, while a page any collaborator writes could otherwise
// name the whiteboard's or the terminal's origin in a nested frame and cut its workers off.
// Measured (Electron 44.8, xvfb, 2026-12-16, load average 29): one framed page walking its
// frames through new names fills the count in 5 to 14 s, so "past the count" is a state any
// embed can reach at will, not a rare one. What it costs then: a worker of a public page in a
// frame of the app's own (a first-party app) loses this machine and the owner's network.
const ORIGIN_LIMIT = 4096;
const WEB_ORIGIN = /^https?:\/\//;

/** The web origin of `url` and the host to judge it by, or null for anything else. */
function webOriginOf(url) {
  try {
    const { origin } = new URL(url);
    return WEB_ORIGIN.test(origin) ? { origin, host: networkHostOf(url) } : null;
  } catch {
    return null;
  }
}

/** The frame tree nodes that are widgets, and the origins their frames went to. O(1) to ask about
 *  an origin, the depth of the frame to ask about a frame; forgetting costs one pass over the
 *  widgets alive, each time a frame is created. */
function createWidgetFrames({ originLimit = ORIGIN_LIMIT, isOwnHost = () => false } = {}) {
  const marked = new Map();
  const origins = new Set();
  let overflowed = false;
  // An origin whose host cannot be read is not known to be the owner's: it stays coverable.
  const onOwnNetwork = (host) => host !== null && isOwnHost(host);

  /** frame-created: remember a direct child of the top frame that was born with the widget name. */
  function note(frame, mainFrame) {
    for (const [id, known] of marked) if (isGone(known)) marked.delete(id);
    try {
      if (frame && frame.parent === mainFrame && frame.name === WIDGET_FRAME_NAME) marked.set(frame.frameTreeNodeId, frame);
    } catch { /* a frame gone before it could be read asks for nothing */ }
  }

  /** True for a widget frame and every frame inside one. Throws when the frame is gone. */
  function inWidget(frame, mainFrame) {
    if (!frame || frame === mainFrame) return false;
    let top = frame;
    while (top.parent && top.parent !== mainFrame) top = top.parent;
    return top.parent === mainFrame && marked.has(top.frameTreeNodeId);
  }

  /** A frame starts for `url`: if it is a widget's, the origin's workers are a widget's from now on. */
  function noteMove(frame, url, mainFrame) {
    let owned = false;
    try { owned = inWidget(frame, mainFrame); } catch { /* gone: nothing will load in it */ }
    const target = owned ? webOriginOf(url) : null;
    if (target === null || origins.has(target.origin) || onOwnNetwork(target.host)) return;
    if (origins.size >= originLimit) overflowed = true;
    else origins.add(target.origin);
  }

  /** A request with no frame: a worker's, known by the origin that issued it. An opaque origin
   *  ("null") is nobody the app's own page could be, so it is taken for a widget's. */
  const ownsOrigin = (origin) => typeof origin === "string"
    && (origin === "null" || origins.has(origin) || (overflowed && WEB_ORIGIN.test(origin) && !onOwnNetwork(networkHostOf(origin))));

  /** True when the request comes from a widget frame, from any frame inside one, or from a worker
   *  of an origin a widget went to. A frame already gone is judged by the origin that asked. */
  function owns(details, mainFrame) {
    try {
      if (details.frame) return inWidget(details.frame, mainFrame);
    } catch { /* fall through to the origin */ }
    return ownsOrigin(details.initiatorOrigin);
  }

  return { note, noteMove, owns, count: () => marked.size, originCount: () => origins.size };
}

/**
 * Filters the requests of the widget frames of `contents`, in its session. `network` is the own
 * network judge (desktop-browser-network.js). Both hooks fail closed for a widget and never
 * touch a request that is not a widget's, so the app's own loopback traffic is as it was.
 * Electron keeps one listener per hook and session: nothing else may register on this session.
 */
function guardWidgetFrames({ contents, network }) {
  const frames = createWidgetFrames({ isOwnHost: network.isOwnNetwork });
  // The session outlives its window, and so do these hooks: a worker of a framed page still asks
  // after the window is closed, when reading the window throws. Then there is no top frame, and
  // the request is judged by the origin that issued it (measured: an exception here stops the
  // main process on its error box, widget-frames smoke 2026-12-16).
  const mainFrame = () => { try { return contents.mainFrame; } catch { return null; } };
  // A window opened from this one by anything but its top frame is nobody the app knows: it is
  // closed at once, and until it is gone what it asks is judged as a widget's (AO70). A window
  // with an opener is judged by it alone, so that case waits for no event.
  const strangers = new WeakSet();
  contents.on("did-create-window", (child) => {
    const opened = child && child.webContents;
    if (!opened || openedByTopFrame(opened, contents)) return;
    strangers.add(opened);
    child.destroy();
  });
  const isStranger = (other) => {
    if (other == null || other === contents) return false;
    if (strangers.has(other)) return true;
    try { return other.opener != null && !openedByTopFrame(other, contents); } catch { return true; }
  };
  // A request that cannot be judged is taken for a widget's: nothing here may throw.
  const owns = (details) => { try { return isStranger(details.webContents) || frames.owns(details, mainFrame()); } catch { return true; } };
  contents.on("frame-created", (_event, created) => frames.note(created && created.frame, mainFrame()));
  const moved = (details) => { if (details && !details.isMainFrame) frames.noteMove(details.frame, details.url, mainFrame()); };
  contents.on("did-start-navigation", moved);
  contents.on("did-redirect-navigation", moved);
  const ses = contents.session;
  // The network's URLs only. The app's own scheme is not held here but by the scheme itself
  // (isForeignInitiator, desktop-app-protocol.js; ruling apps-os AO73 as amended): no hook is
  // offered what a worker asks of a scheme served by protocol.handle, and a hook on every URL
  // cost each of the app's own requests about 0.06 ms (both measured in Electron 44.8, 2026-12-16).
  ses.webRequest.onBeforeRequest({ urls: NETWORK_URLS }, (details, callback) => {
    if (!owns(details)) return callback({});
    // A second witness of where a widget's frames go, should a move ever be reported late.
    if (details.resourceType === "subFrame") frames.noteMove(details.frame, details.url, mainFrame());
    const host = networkHostOf(details.url);
    if (host === null) return callback({ cancel: true });
    return network.isPrivateTarget(host).then((cancel) => callback({ cancel }), () => callback({ cancel: true }));
  });
  ses.webRequest.onHeadersReceived({ urls: NETWORK_URLS }, (details, callback) => {
    if (!owns(details)) return callback({});
    let cancel = true;
    try {
      cancel = Boolean(details.ip) && network.isPrivateIp(details.ip);
    } catch { /* fail closed: cancel stays true */ }
    return callback(cancel ? { cancel: true } : {});
  });
  return frames;
}

/** The guard for a window's own contents, judged by the names its own session resolves. Called
 *  before the window's first page loads, so no widget frame is ever created unseen. A throw here
 *  stops the window on purpose: the page is told it may frame widgets (--osionos-widget-frames)
 *  only because of this. */
function guardWindowWidgets(contents) {
  return guardWidgetFrames({ contents, network: createOwnNetwork({ resolveHost: (host) => contents.session.resolveHost(host) }) });
}

module.exports = { createWidgetFrames, guardWidgetFrames, guardWindowWidgets, WIDGET_FRAME_NAME, NETWORK_URLS, ORIGIN_LIMIT };
