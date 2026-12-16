"use strict";
// The network rule of one app's views (Apps OS S2, ruling apps-os AO33). The web tab lets a page
// on the owner's network reach the rest of it, as any browser does. An app view does not: the one
// private thing it reaches is the app's own recorded address. So an app the owner added cannot be
// used to look around their network, and never reaches this program's own local services.
// Pure: the resolver, the address classes and the pin are injected (tested without Electron).

const { isBrowsableUrl } = require("./desktop-browser-url");
const { networkHostOf, askerUrls, PRIVATE_ADDRESS, NAME_NOT_RESOLVED } = require("./desktop-browser-partition");

const ADDRESS_CHANGED = { problem: { kind: "blocked", detail: "address-changed" }, title: "" };
const SOCKET_SCHEME = { "ws:": "http:", "wss:": "https:" };

function parsed(url) {
  try {
    return new URL(url);
  } catch {
    return null;
  }
}

// The origin an address is recorded by; a socket counts as the origin of the page it serves.
function originOf(url) {
  const at = parsed(url);
  if (!at) return null;
  const scheme = SOCKET_SCHEME[at.protocol] || at.protocol;
  return scheme === "http:" || scheme === "https:" ? `${scheme}//${at.host}` : null;
}

const portOf = (at) => Number(at.port) || (at.protocol === "https:" || at.protocol === "wss:" ? 443 : 80);

// endpoints: [{ origin, network }], the app's recorded addresses (the codec's readEndpoints);
// `network` is the class a literal address has, or "named" for a name.
// resolve(host) => addresses[]; classOf(address) => a class or null; classesOf(addresses) => one
// comparable word ("lan", "lan+public") or null: the probe's own (native/appProbe.mjs), so a
// view and a health check never disagree on where an address is.
// pin { get(endpoint), set(endpoint, word) }: the class a NAMED endpoint first resolved to on this
// device, shared with the health checks. base: the web tab's own-network judge
// (desktop-browser-network.js) with no owner host ever added (AO33 d). ownPorts(): AO15.
// Caveat: the name is resolved here and Chromium resolves it again to connect; an answer that
// changes in between gets one request out, and withholds() keeps its response from the page. A
// first load of a name trusts whatever it resolves to (trust on first use). A response that
// carries no address (cached, or through a proxy) is not checked at all. The pin is a class, not
// an address: a name the app controls can be pointed at another machine of the same class and
// read from the app's own page (asap#286, ruled 2026-12-16: the pin becomes an address the owner
// alone changes). An app at a public name inside the owner's own prefix is refused until then.
function createEndpointNetwork({ endpoints, resolve, classOf, classesOf, pin, base, ownPorts = () => [], onReport }) {
  const byOrigin = new Map(endpoints.map((endpoint) => [endpoint.origin, endpoint]));
  const endpointOf = (url) => byOrigin.get(originOf(url)) || null;
  const recorded = (endpoint) => (endpoint.network === "named" ? pin.get(endpoint) : endpoint.network);
  const ownsPort = (at) => [...ownPorts()].includes(portOf(at));
  const isPrivate = (word) => String(word) !== "public";
  // A name recorded on the internet that now answers from the owner's own prefix has moved, though
  // its class word still reads public (a global IPv6 address of a machine at home).
  const cameHome = (word, addresses) => !isPrivate(word) && addresses.some(base.isPrivateIp);

  // Why one of the app's own addresses is refused right now, or null (AO33 c). Only a page load
  // or the app's own page may place a name for the first time.
  async function refusalOf(endpoint, at, mayPin) {
    let addresses;
    try {
      addresses = await resolve(at.hostname.replace(/^\[|\]$/gu, ""));
    } catch {
      return NAME_NOT_RESOLVED;
    }
    if (addresses.length === 0) return NAME_NOT_RESOLVED;
    const now = classesOf(addresses);
    if (now === null || cameHome(now, addresses)) return PRIVATE_ADDRESS;
    if (now.split("+").includes("loopback") && ownsPort(at)) return PRIVATE_ADDRESS;
    const expected = recorded(endpoint);
    if (expected === undefined && !mayPin) return PRIVATE_ADDRESS;
    if (expected === undefined) pin.set(endpoint, now);
    return expected === undefined || now === expected ? null : ADDRESS_CHANGED;
  }

  async function strangerRefusal(host) {
    const kind = await base.targetKind(host);
    if (kind === "public") return null;
    return kind === "private" ? PRIVATE_ADDRESS : NAME_NOT_RESOLVED;
  }

  const fromOwnPages = (details) => askerUrls(details).every((url) => endpointOf(url) !== null);

  /** onBeforeRequest: true cancels. */
  async function cancels(details) {
    const at = parsed(details.url);
    const host = networkHostOf(details.url);
    if (!at || host === null) return false;
    const endpoint = endpointOf(details.url);
    if (details.resourceType === "mainFrame") {
      // (a) and (c): the app's own address, where it was recorded, from anywhere (a sign-in page
      // coming back is a main-frame move); any other address only when it is public.
      const refusal = endpoint ? await refusalOf(endpoint, at, true) : await strangerRefusal(host);
      if (refusal) onReport(details.webContents, refusal);
      return refusal !== null;
    }
    if (!endpoint) return base.isPrivateTarget(host);
    // (b) and (c): every request to one of the app's addresses is placed again, and an address on
    // the owner's network answers only the app's own pages, top frame included.
    const own = fromOwnPages(details);
    return (await refusalOf(endpoint, at, own)) !== null || (isPrivate(recorded(endpoint)) && !own);
  }

  /** onHeadersReceived: true withholds the response. */
  function withholds(details) {
    const at = parsed(details.url);
    if (!details.ip || !at || networkHostOf(details.url) === null) return false;
    const endpoint = endpointOf(details.url);
    const place = classOf(details.ip);
    const word = endpoint ? recorded(endpoint) : null;
    const moved = endpoint
      ? !String(word).split("+").includes(place) || (place === "loopback" && ownsPort(at)) || cameHome(word, [details.ip])
      : base.isPrivateIp(details.ip);
    if (moved && details.resourceType === "mainFrame") onReport(details.webContents, endpoint ? ADDRESS_CHANGED : PRIVATE_ADDRESS);
    return moved;
  }

  // The navigation events are synchronous, so this judges by the address as written; a public
  // name that resolves private passes here and is cancelled by cancels() before it is asked.
  // `from` is not read: a sign-in page comes back to the app by a move of the top frame.
  const mayMove = (_from, to) => isBrowsableUrl(to) && (endpointOf(to) !== null || !base.isOwnNetwork(networkHostOf(to)));

  return { cancels, withholds, mayMove };
}

module.exports = { createEndpointNetwork, originOf, ADDRESS_CHANGED };
