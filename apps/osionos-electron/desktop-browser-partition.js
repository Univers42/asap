"use strict";
// The web tab's partition (ADR 0109): made on the first open, never at start (WM1), and hardened
// before its first request. electron's session module is passed in; this file never loads electron.

const { isPrivateAddress, isOwnNetworkHost } = require("./desktop-browser-url");
const { applyProxyBypass } = require("./desktop-proxy");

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

const isOwnNetworkPage = (url) => isOwnNetworkHost(networkHostOf(url));

// BM1. Caveat: the name is resolved here and Chromium resolves it again to connect; an answer that
// changes in between (DNS rebinding with a zero TTL) gets one request through. WebRTC and
// WebTransport never pass webRequest, so this filter does not see them. A failed lookup lets the
// request go: Chromium's own lookup then fails the same way.
function privateRequestFilter(resolveHost) {
  const resolvesPrivate = async (host) => {
    try {
      const resolved = await resolveHost(host);
      return (resolved && resolved.endpoints || []).some((endpoint) => isPrivateAddress(endpoint.address));
    } catch {
      return false;
    }
  };
  return async (details) => {
    if (details.resourceType === "mainFrame") return false;
    const host = networkHostOf(details.url);
    if (host === null || askerUrls(details).every(isOwnNetworkPage)) return false;
    return isOwnNetworkHost(host) || resolvesPrivate(host);
  };
}

function refuseEverything(ses, onProblem) {
  ses.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
  ses.setPermissionCheckHandler(() => false);
  ses.setDevicePermissionHandler(() => false);
  ses.setSpellCheckerEnabled(false);
  ses.on("will-download", (event, _item, contents) => {
    event.preventDefault();
    onProblem(contents, { kind: "blocked", detail: "download" });
  });
}

/** The hardened partition, once its proxy rule is in place. Rejects when the proxy step fails. */
async function openPartition({ session, resolveHost, onProblem }) {
  const ses = session.fromPartition(PARTITION);
  refuseEverything(ses, onProblem);
  const cancels = privateRequestFilter(resolveHost || ((host) => ses.resolveHost(host)));
  // An unexpected throw cancels: the filter fails closed.
  ses.webRequest.onBeforeRequest((details, callback) => {
    cancels(details).then((cancel) => callback({ cancel }), () => callback({ cancel: true }));
  });
  await applyProxyBypass(ses, OWN_NETWORK_BYPASS);
  return ses;
}

module.exports = { openPartition, PARTITION };
