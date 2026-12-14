"use strict";
// The one judge of "the owner's own network" (ADR 0111 BM1, BM2), shared by the navigation guard and
// the request filter so the two can never disagree: a private literal or reserved suffix, a name the
// owner opened themselves that resolved private, or an address inside this machine's own prefixes.

const os = require("node:os");
const { isOwnNetworkHost, isPrivateAddress, isInPrefix } = require("./desktop-browser-url");

const PREFIX_TTL_MS = 30000;

function readPrefixes(networkInterfaces) {
  try {
    return Object.values(networkInterfaces() || {}).flat().map((entry) => entry && entry.cidr).filter(Boolean);
  } catch {
    return [];
  }
}

async function resolvedAddresses(resolveHost, host) {
  const answer = await resolveHost(host);
  return ((answer && answer.endpoints) || []).map((endpoint) => endpoint.address);
}

// Caveat: the interface list is cached for PREFIX_TTL_MS, so a network joined since is seen up to 30 s
// late (under-reports: its addresses read public meanwhile); a VPN's routed ranges that are not
// on-link appear in no interface cidr and stay public. A name in ownerHosts keeps LAN powers until
// the app quits, even if its DNS answer later turns public.
function createOwnNetwork({ resolveHost, networkInterfaces = os.networkInterfaces, now = Date.now }) {
  const ownerHosts = new Set();
  let prefixes = [];
  let readAt = -Infinity;
  const ownPrefixes = () => {
    if (now() - readAt >= PREFIX_TTL_MS) {
      prefixes = readPrefixes(networkInterfaces);
      readAt = now();
    }
    return prefixes;
  };
  const inOwnPrefix = (address) => ownPrefixes().some((cidr) => isInPrefix(address, cidr));
  const isOwnNetwork = (host) => typeof host === "string" && host !== ""
    && (isOwnNetworkHost(host) || ownerHosts.has(host.toLowerCase()) || inOwnPrefix(host));
  const isPrivateIp = (address) => isPrivateAddress(address) || inOwnPrefix(address);
  // "unresolved" is kept apart from "private" so a typo is reported as one, yet both are refused.
  const targetKind = async (host) => {
    if (isOwnNetwork(host)) return "private";
    try {
      return (await resolvedAddresses(resolveHost, host)).some(isPrivateIp) ? "private" : "public";
    } catch {
      return "unresolved";
    }
  };
  // A lookup that fails is refused: a name we cannot place is not let near the LAN.
  const isPrivateTarget = async (host) => (await targetKind(host)) !== "public";
  const addOwnerHost = async (host) => {
    if (typeof host !== "string" || host === "") return;
    let joins = isOwnNetwork(host);
    if (!joins) joins = await resolvedAddresses(resolveHost, host).then((all) => all.some(isPrivateIp), () => false);
    if (joins) ownerHosts.add(host.toLowerCase());
  };
  return { isOwnNetwork, isPrivateIp, isPrivateTarget, targetKind, addOwnerHost };
}

module.exports = { createOwnNetwork, PREFIX_TTL_MS };
