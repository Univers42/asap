"use strict";
// What the web tab may load (ADR 0109; contract: docs/superpowers/specs/2026-11-20-simple-browser-
// design.md "Address rules"). Pure: main checks every URL here before a view sees it, and the page's
// copy of the rules (src/shared/lib/webTab) shares the fixture test/fixtures/browser-url-cases.json.
// Every host goes through the WHATWG URL parser first, so http://2130706433/ and http://0x7f.1/ are
// read as 127.0.0.1, the way Chromium will connect to them.

const MAX_URL = 2048;
const WEB_SCHEMES = new Set(["http:", "https:"]);
const UNSAFE_TEXT = /[\s\u0000-\u001f\u007f]/u;
const SCHEME = /^([a-z][a-z0-9+.-]*):(.*)$/isu;
const PORT_ONLY = /^\d{1,5}(?:[/?#]|$)/u;
const IPV4_TEXT = /^\d{1,3}(?:\.\d{1,3}){3}$/u;
const LOCAL_SUFFIX = /\.(?:lan|local|home\.arpa|internal|localhost)$/iu;
const SINGLE_LABEL = /^[a-z0-9-]+$/iu;
const DOTTED_NAME = /^[^.]+(?:\.[^.]+)+$/u;
const LETTERS_TLD = /\.\p{L}{2,}$/u;
const QUERY = "{query}";

function parseUrl(text) {
  try { return new URL(text); } catch { return null; }
}

function isBrowsableUrl(url) {
  const parsed = url instanceof URL ? url : typeof url === "string" && url.length <= MAX_URL ? parseUrl(url) : null;
  if (!parsed) return false;
  return WEB_SCHEMES.has(parsed.protocol) && parsed.hostname !== "" && parsed.username === "" && parsed.password === "" && parsed.href.length <= MAX_URL;
}

function hostScheme(host, port) {
  if (host.startsWith("[")) return "http";
  if (IPV4_TEXT.test(host) || host.toLowerCase() === "localhost" || LOCAL_SUFFIX.test(host)) return "http";
  if (SINGLE_LABEL.test(host)) return port ? "http" : null;
  return DOTTED_NAME.test(host) && LETTERS_TLD.test(host) ? "https" : null;
}

function schemeFor(text) {
  const authority = /^[^/?#]*/u.exec(text)[0];
  const hostPort = /^(\[[0-9a-f:.]+\]|[^:[\]]+)(?::(\d{1,5}))?$/iu.exec(authority);
  return hostPort ? hostScheme(hostPort[1], hostPort[2]) : null;
}

function readAddress(text) {
  if (typeof text !== "string") return { reason: "not-an-address" };
  const trimmed = text.trim();
  if (trimmed.length > MAX_URL) return { reason: "too-long" };
  if (trimmed === "" || UNSAFE_TEXT.test(trimmed)) return { reason: "not-an-address" };
  const scheme = SCHEME.exec(trimmed);
  let candidate;
  if (scheme && !PORT_ONLY.test(scheme[2])) {
    if (!WEB_SCHEMES.has(`${scheme[1].toLowerCase()}:`)) return { reason: "refused-scheme" };
    candidate = trimmed;
  } else {
    const prefix = schemeFor(trimmed);
    if (!prefix) return { reason: "not-an-address" };
    candidate = `${prefix}://${trimmed}`;
  }
  const parsed = parseUrl(candidate);
  if (parsed && parsed.href.length > MAX_URL) return { reason: "too-long" };
  return isBrowsableUrl(parsed) ? { url: parsed.href } : { reason: "not-an-address" };
}

// Caveat: a file-like name whose extension is also a top-level domain (notes.md, setup.sh) reads as
// an address (https://notes.md/); the launcher keeps a page with that exact title first. A single
// word with no port (intranet) is never an address: type it with http:// or a port.
function normalizeBrowserUrl(text) {
  return readAddress(text).url || null;
}

function canonicalHost(hostOrIp) {
  if (typeof hostOrIp !== "string" || hostOrIp.trim() === "") return null;
  let host = hostOrIp.trim().toLowerCase().replace(/\.$/u, "");
  if (host.includes(":") && !host.startsWith("[")) host = `[${host}]`;
  const parsed = parseUrl(`http://${host}/`);
  return parsed ? parsed.hostname : null;
}

function isPrivateIpv4([a, b]) {
  return a === 0 || a === 10 || a === 127 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31)
    || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127);
}

function ipv6Words(bracketed) {
  const [head, tail] = bracketed.slice(1, -1).split("::");
  const part = (s) => (s ? s.split(":").map((w) => Number.parseInt(w, 16)) : []);
  const left = part(head);
  const right = tail === undefined ? [] : part(tail);
  return [...left, ...new Array(8 - left.length - right.length).fill(0), ...right];
}

function embeddedIpv4(words) {
  return [words[6] >> 8, words[6] & 0xff, words[7] >> 8, words[7] & 0xff];
}

// Caveat: 6to4 (2002::/16) and site-specific NAT64 prefixes that embed a private IPv4 are read as
// public; the well-known NAT64 prefix 64:ff9b::/96 and the IPv4-mapped form are unwrapped.
function isPrivateIpv6(words) {
  const zeroUpTo = (n) => words.slice(0, n).every((w) => w === 0);
  if (zeroUpTo(7) && words[7] <= 1) return true;
  if ((words[0] & 0xfe00) === 0xfc00 || (words[0] & 0xffc0) === 0xfe80) return true;
  const mapped = zeroUpTo(5) && words[5] === 0xffff;
  const nat64 = words[0] === 0x64 && words[1] === 0xff9b && words.slice(2, 6).every((w) => w === 0);
  return (mapped || nat64) && isPrivateIpv4(embeddedIpv4(words));
}

// A name that is not an IP literal is private only when it is localhost: what a public name resolves
// to is the caller's question (desktop-browser.js asks the partition's resolver).
function isPrivateAddress(hostOrIp) {
  const host = canonicalHost(hostOrIp);
  if (!host) return false;
  if (host === "localhost" || host.endsWith(".localhost")) return true;
  if (host.startsWith("[")) return isPrivateIpv6(ipv6Words(host));
  if (IPV4_TEXT.test(host)) return isPrivateIpv4(host.split(".").map(Number));
  return false;
}

// An address as its bits, one string of "0"/"1"; null for a name. The family is the length (32 or 128).
function addressBits(hostOrIp) {
  const host = canonicalHost(hostOrIp);
  if (!host) return null;
  if (host.startsWith("[")) return ipv6Words(host).map((w) => w.toString(2).padStart(16, "0")).join("");
  if (!IPV4_TEXT.test(host)) return null;
  return host.split(".").map((o) => Number(o).toString(2).padStart(8, "0")).join("");
}

// Whether an address sits inside a prefix such as os.networkInterfaces() reports ("192.168.1.5/24").
// A /0 would hold the whole internet, so it never counts.
function isInPrefix(hostOrIp, cidr) {
  const match = typeof cidr === "string" ? /^(.+)\/(\d{1,3})$/u.exec(cidr) : null;
  const bits = addressBits(hostOrIp);
  const prefix = match ? addressBits(match[1]) : null;
  const length = match ? Number(match[2]) : 0;
  if (!bits || !prefix || bits.length !== prefix.length || length < 1 || length > bits.length) return false;
  return bits.slice(0, length) === prefix.slice(0, length);
}

// The owner's own network: a private literal, or a name under a suffix no public registry hands out,
// so a page there is judged by where it is rather than by what its name resolves to.
function isOwnNetworkHost(hostOrIp) {
  const host = canonicalHost(hostOrIp);
  return host !== null && (isPrivateAddress(host) || LOCAL_SUFFIX.test(host));
}

function isSafeSearchUrl(parsed) {
  return parsed !== null && parsed.protocol === "https:" && parsed.hostname !== "" && parsed.username === ""
    && parsed.password === "" && !isPrivateAddress(parsed.hostname);
}

function isSearchTemplate(template) {
  if (typeof template !== "string" || template.length > MAX_URL || !template.includes(QUERY)) return false;
  if (!/^https:\/\//iu.test(template) || UNSAFE_TEXT.test(template)) return false;
  const authority = /^https:\/\/([^/?#]*)/iu.exec(template)[1];
  if (authority.includes("{") || authority.includes("}")) return false;
  return isSafeSearchUrl(parseUrl(template.split(QUERY).join("q")));
}

// The query is percent-encoded once and every {query} replaced in a single split, so a query that
// itself holds "{query}" (encoded to %7Bquery%7D) is never expanded again.
function fillSearchTemplate(template, query) {
  if (!isSearchTemplate(template) || typeof query !== "string") return null;
  const filled = parseUrl(template.split(QUERY).join(encodeURIComponent(query)));
  return isSafeSearchUrl(filled) && filled.href.length <= MAX_URL ? filled.href : null;
}

module.exports = { readAddress, normalizeBrowserUrl, isBrowsableUrl, isPrivateAddress, isOwnNetworkHost, isInPrefix, isSearchTemplate, fillSearchTemplate, MAX_URL };
