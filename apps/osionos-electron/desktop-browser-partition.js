"use strict";
// The web tab's partition (ADR 0111): made on the first open, never at start (WM1), and hardened
// before its first request. electron's session module is passed in; this file never loads electron.

const { applyProxyBypass } = require("./desktop-proxy");
const { PREVIEW_SCHEME, FONT_SCHEME, sameToken, fontUrlOf, previewUrlOf } = require("./desktop-browser-preview");
const { noteMainFrameRequest, isRetryable } = require("./desktop-browser-retry");
const { safeFileName } = require("./desktop-page-actions");
const { installPermissionDefault } = require("./desktop-permissions");

const PARTITION = "persist:osionos-browser";
const NETWORK_SCHEMES = new Set(["http:", "https:", "ws:", "wss:"]);

// SB16: the owner's network goes direct, never through the system proxy, so a LAN name or address
// never reaches the proxy's operator. Caveat: Chromium takes fixed rules, so the system proxy is
// copied once (desktop-proxy.js): a PAC script's per-URL choices become its answer for
// https://example.com, and a public name that resolves to a LAN address still goes to the proxy.
const OWN_NETWORK_BYPASS = [
  "*.local", "*.lan", "*.home.arpa", "*.internal", "*.localhost",
  "127.0.0.0/8", "10.0.0.0/8", "172.16.0.0/12", "192.168.0.0/16", "100.64.0.0/10", "169.254.0.0/16", "0.0.0.0/8",
  "[::1]", "fc00::/7", "fe80::/10",
].join(";");

function networkHostOf(url) {
  try {
    const parsed = new URL(url);
    return NETWORK_SCHEMES.has(parsed.protocol) ? parsed.hostname : null;
  } catch {
    return null;
  }
}

// A destroyed frame throws on read; that page is unknown, and unknown counts as public.
function askerUrls(details) {
  try {
    const frame = details.frame;
    return frame ? [frame.url, frame.top ? frame.top.url : null] : [null];
  } catch {
    return [null];
  }
}

// A refused main frame takes the page with it, so the last page's title no longer names the tab.
const PRIVATE_ADDRESS = { problem: { kind: "blocked", detail: "private-address" }, title: "" };
const NAME_NOT_RESOLVED = { problem: { kind: "failed", detail: "ERR_NAME_NOT_RESOLVED" }, title: "" };
// WR-10: with the network down every name fails here, before Chromium asks, so this is the failure a
// lost connection really gives a web tab. The cancelled load commits nothing, so a reload would show
// the page before it: `asked` keeps the address, and asking again goes through this same filter.
const unresolved = (details) => ({ ...NAME_NOT_RESOLVED, asked: String(details.url), problem: { ...NAME_NOT_RESOLVED.problem, code: -105, retryable: isRetryable(details.webContents, -105) } });

// BM1, judged by the one own-network predicate (desktop-browser-network.js). Caveat: the name is
// resolved here and Chromium resolves it again to connect; an answer that changes in between (DNS
// rebinding with a zero TTL) gets one request out, and the response filter below withholds only its
// answer. A failed lookup fails closed: the load is cancelled and reported as ERR_NAME_NOT_RESOLVED.
// WebRTC's non-proxied UDP is off (desktop-browser-view.js), but TURN over TCP to a server the page
// names, and WebTransport, never pass webRequest.
function privateRequestFilter(network, onReport) {
  const fromOwnNetwork = (details) => askerUrls(details).every((url) => network.isOwnNetwork(networkHostOf(url)));
  return async (details) => {
    const host = networkHostOf(details.url);
    if (host === null) return false;
    if (details.resourceType === "mainFrame") {
      if (network.isOwnNetwork(host)) return false;
      const kind = await network.targetKind(host);
      if (kind === "public") return false;
      onReport(details.webContents, kind === "private" ? PRIVATE_ADDRESS : unresolved(details));
      return true;
    }
    return !fromOwnNetwork(details) && network.isPrivateTarget(host);
  };
}

// Caveat: by the time headers arrive the request was already sent to whatever address Chromium
// connected to; this withholds only the response. Without details.ip (absent from Electron's
// typings, cached or proxied responses) it does nothing.
function privateResponseFilter(network, onReport) {
  return (details) => {
    const host = networkHostOf(details.url);
    if (!details.ip || host === null || !network.isPrivateIp(details.ip) || network.isOwnNetwork(host)) return false;
    const isMainFrame = details.resourceType === "mainFrame";
    if (!isMainFrame && askerUrls(details).every((url) => network.isOwnNetwork(networkHostOf(url)))) return false;
    if (isMainFrame) onReport(details.webContents, PRIVATE_ADDRESS);
    return true;
  };
}

// LP17: a token answers only its own page. A main frame's details.frame is still the page it leaves
// (measured, Electron 44), so that load is judged by the tab the token is bound to; anything else
// asks by its frame's top. With no preview given, every asap-preview request is cancelled.
function previewRequestCancels(details, preview) {
  if (!preview) return true;
  if (details.resourceType === "mainFrame") return !preview.boundHere(details.webContents, details.url);
  return !sameToken(askerUrls(details)[1], details.url);
}

// asap #245 FR4/FR5: asap-preview is not CORS-enabled (HL1), so a page's font load is redirected to
// asap-font, the one scheme that is; any other load of asap-font (xhr, a CSS or JSON module, a frame)
// is cancelled, so script reads none of its bytes (measured, Electron 44.8.0). The handler sees no
// Sec-Fetch-Dest, so Chromium's resourceType here is the only signal that tells the two apart.
function previewAnswer(details, preview) {
  const url = String(details.url);
  if (url.startsWith(`${FONT_SCHEME}:`)) {
    const isPagesFont = Boolean(preview) && details.resourceType === "font" && sameToken(askerUrls(details)[1], previewUrlOf(url));
    return { cancel: !isPagesFont };
  }
  if (previewRequestCancels(details, preview)) return { cancel: true };
  return details.resourceType === "font" ? { redirectURL: fontUrlOf(url) } : { cancel: false };
}

// BD15 as amended by the page menu's ruling (WM6): the one download admitted is a save the owner
// chose in the menu, matched on the webContents and the URL main asked for (the first of the
// chain, so a redirect still matches), once; Electron then asks the owner where it goes.
const askedUrlOf = (item) => {
  try {
    return item.getURLChain()[0];
  } catch {
    return null;
  }
};

function refuseEverything(ses, onReport, saves = null) {
  installPermissionDefault(ses);
  ses.setSpellCheckerEnabled(false);
  ses.on("will-download", (event, item, contents) => {
    if (saves && saves.take(contents, askedUrlOf(item))) {
      item.setSaveDialogOptions({ defaultPath: safeFileName(item.getFilename(), "download") });
      return;
    }
    event.preventDefault();
    onReport(contents, { problem: { kind: "blocked", detail: "download" } });
  });
}

/** OR11: empties a partition the owner keeps (its key stays, so no second session is left behind).
 *  One step after another in the ruling's order: the sockets close last, once nothing they could
 *  carry back (a cookie, a login, a cached name) is left. Rejects with the first step that fails.
 *  A page still loaded in the partition can write again as this runs, so callers close its view first. */
async function clearPartition(ses) {
  await ses.clearStorageData();
  await ses.clearCache();
  await ses.clearCodeCaches({});
  await ses.clearAuthCache();
  await ses.clearHostResolverCache();
  await ses.closeAllConnections();
}

/** The hardened partition, once its proxy rule is in place. Rejects when the proxy step fails.
 *  `name` and `filters` are an app's (ruling apps-os AO32): its own partition, and its own
 *  { cancels(details): Promise<boolean>, withholds(details): boolean } in place of the web tab's
 *  own-network pair. Everything else is the same hardening, and an app gets no preview. */
async function openPartition({ session, network, onReport, preview = null, name = PARTITION, filters = null, saves = null }) {
  const ses = session.fromPartition(name);
  refuseEverything(ses, onReport, saves);
  // LP7: the scheme answers in this partition alone; a retry after a failed proxy step reuses it.
  if (preview && !ses.protocol.isProtocolHandled(PREVIEW_SCHEME)) ses.protocol.handle(PREVIEW_SCHEME, preview.serve);
  if (preview && !ses.protocol.isProtocolHandled(FONT_SCHEME)) ses.protocol.handle(FONT_SCHEME, preview.serveFont);
  const cancels = filters ? filters.cancels : privateRequestFilter(network, onReport);
  // An unexpected throw cancels: both filters fail closed.
  ses.webRequest.onBeforeRequest((details, callback) => {
    noteMainFrameRequest(details);
    const url = String(details.url);
    if (url.startsWith(`${PREVIEW_SCHEME}:`) || url.startsWith(`${FONT_SCHEME}:`)) {
      let decision = { cancel: true };
      try { decision = previewAnswer(details, preview); } catch { /* fail closed */ }
      callback(decision);
      return;
    }
    cancels(details).then((cancel) => callback({ cancel }), () => callback({ cancel: true }));
  });
  const withholds = filters ? filters.withholds : privateResponseFilter(network, onReport);
  ses.webRequest.onHeadersReceived((details, callback) => {
    let cancel = true;
    try { cancel = withholds(details); } catch { /* fail closed: cancel stays true */ }
    callback(cancel ? { cancel: true } : {});
  });
  await applyProxyBypass(ses, OWN_NETWORK_BYPASS);
  return ses;
}

module.exports = { openPartition, clearPartition, PARTITION, networkHostOf, askerUrls, PRIVATE_ADDRESS, NAME_NOT_RESOLVED };
