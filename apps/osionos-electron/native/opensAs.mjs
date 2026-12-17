// A program of this computer that opens as a web address inside the app (ruling apps-one-runtime
// OR5, OR8, OR11, OR15, OR16). The address rules, the app key and the owner's choices live here
// once; main's IPC glue (desktop-opens-as.js) only calls them. The choices are a file of this
// install written by main alone, never the synced workspace row, so another member cannot change
// what the owner's click opens (OR11).
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import browserUrl from "../desktop-browser-url.js";
import { readJson, writeJson } from "./jsonStore.mjs";

const { isOwnNetworkHost, MAX_URL } = browserUrl;

export const PRIVATE_SHELF = "use the Private shelf for local addresses";
const NOT_AN_ADDRESS = "type a web address, such as https://app.slack.com";
const HTTPS_ONLY = "only an https address opens inside";
const NO_USERINFO = "an address with a name or a password in it is refused";
const NO_PORT = "only the usual https port opens inside";
// Caveat: one exact origin, never a pattern, so no Public Suffix List is needed to know where a
// pattern would stop; an app whose sign-in hops to a sibling name still works through OR7's
// public off-home moves, it just shows that origin instead of the app's name while there.
const NO_WILDCARD = "type one exact address: a * is refused";
const NO_TRAILING_DOT = "type the address without the final dot";
const NAME_NOT_NUMBER = "type the site's name, not its number";

const PROGRAM_ID = /^[bdsp][0-9a-f]{16}$/u;
const PROGRAM_APP = /^program-[0-9a-f]{12}$/u;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;
const UNSAFE_TEXT = /[\s\u0000-\u001f\u007f]/u;
const IPV4 = /^\d{1,3}(?:\.\d{1,3}){3}$/u;
const EMPTY = Object.freeze({ v: 1, apps: Object.freeze({}) });

function parseUrl(text) {
  try { return new URL(text); } catch { return null; }
}

// The parser reads 2130706433, 0177.0.0.1 and 0x7f.1 as 127.0.0.1, so every host check below sees
// the address Chromium would connect to. A name with no dot only resolves through the machine's
// own search domains, so it is the owner's network too.
const isLocalHost = (host) => isOwnNetworkHost(host) || (!host.startsWith("[") && !host.replace(/\.$/u, "").includes("."));

function hostRefusal(host) {
  if (isLocalHost(host)) return PRIVATE_SHELF;
  if (host.startsWith("[")) return NAME_NOT_NUMBER;
  if (host.includes("*")) return NO_WILDCARD;
  if (host.endsWith(".")) return NO_TRAILING_DOT;
  return IPV4.test(host) ? NAME_NOT_NUMBER : null;
}

/** OR5: the one https origin the text names, or the reason it is refused, in the owner's words. */
export function readHomeOrigin(text) {
  const typed = typeof text === "string" ? text.trim() : "";
  if (typed === "" || typed.length > MAX_URL || UNSAFE_TEXT.test(typed)) return { reason: NOT_AN_ADDRESS };
  const parsed = parseUrl(typed.includes("://") ? typed : `https://${typed}`);
  if (!parsed || parsed.hostname === "") return { reason: NOT_AN_ADDRESS };
  const refused = hostRefusal(parsed.hostname);
  if (refused) return { reason: refused };
  if (parsed.protocol !== "https:") return { reason: HTTPS_ONLY };
  if (parsed.username !== "" || parsed.password !== "") return { reason: NO_USERINFO };
  if (parsed.port !== "") return { reason: NO_PORT };
  return { origin: parsed.origin };
}

/** D1: the http(s) address on this computer or its network that the text names, as main reads it,
 *  or null. A program never opens as it (OR5 stands); the owner may add it to Private apps instead. */
export function readLocalAddress(text) {
  const typed = typeof text === "string" ? text.trim() : "";
  if (typed === "" || typed.length > MAX_URL || UNSAFE_TEXT.test(typed)) return null;
  const parsed = parseUrl(typed.includes("://") ? typed : `http://${typed}`);
  if (!parsed || parsed.hostname === "" || (parsed.protocol !== "http:" && parsed.protocol !== "https:")) return null;
  if (parsed.username !== "" || parsed.password !== "" || !isLocalHost(parsed.hostname)) return null;
  return parsed.href.length > MAX_URL ? null : parsed.href;
}

/** OR8: the app key of a program main listed: opaque and stable, so a page holds no path or name. */
export function programAppId(programId) {
  if (typeof programId !== "string" || !PROGRAM_ID.test(programId)) return null;
  return `program-${crypto.createHash("sha256").update(programId).digest("hex").slice(0, 12)}`;
}

const isStore = (data) => data !== null && typeof data === "object" && data.v === 1
  && data.apps !== null && typeof data.apps === "object" && !Array.isArray(data.apps);

/** file: the owner-only JSON of this install. randomUUID: the partition maker (a test's own). */
export function openOpensAs({ file, randomUUID = () => crypto.randomUUID() }) {
  // Caveat: read once per run and then held; main is the file's only writer, so a hand edit made
  // while the app runs is seen at the next start only.
  let data = null;
  const read = () => (data ??= readJson(file, { isValid: isStore, empty: EMPTY, name: "opens_as" }));
  const stored = (programId) => (typeof programId === "string" && PROGRAM_ID.test(programId) && Object.hasOwn(read().apps, programId) ? read().apps[programId] : null);
  // An entry that no longer passes the rules opens nothing: a hand-edited private address reads as
  // "open as the program" rather than as a way past OR5.
  const entryOf = (programId) => {
    const entry = stored(programId);
    const ok = entry !== null && typeof entry === "object" && typeof entry.origin === "string"
      && readHomeOrigin(entry.origin).origin === entry.origin && typeof entry.partition === "string" && UUID.test(entry.partition);
    return ok ? entry : null;
  };
  const choiceOf = (programId) => {
    const entry = entryOf(programId);
    return entry ? { kind: "web", origin: entry.origin, appId: programAppId(programId) } : { kind: "program" };
  };
  const write = (apps) => {
    const next = { v: 1, apps };
    writeJson(file, next, { name: "opens_as" });
    data = next;
  };

  /** address: the owner's text from main's box, or null for "Open as the program". retired: the
   *  partition the caller deletes (AO39, on the program). toClear: the partition the caller clears
   *  in place and keeps (OR11, on a new address): rotating it would leave one more session that
   *  cannot be torn down (OR38(b)). */
  function choose(programId, address) {
    if (typeof programId !== "string" || !PROGRAM_ID.test(programId)) return { ok: false, reason: "unknown_app" };
    const before = stored(programId);
    const kept = typeof before?.partition === "string" && UUID.test(before.partition) ? before.partition : null;
    if (address === null) {
      if (before !== null) {
        const { [programId]: _gone, ...rest } = read().apps;
        write(rest);
      }
      return { ok: true, opensAs: { kind: "program" }, retired: kept, toClear: null };
    }
    const home = readHomeOrigin(address);
    if (!home.origin) return { ok: false, reason: "refused", why: home.reason };
    if (entryOf(programId)?.origin === home.origin) return { ok: true, opensAs: choiceOf(programId), retired: null, toClear: null };
    write({ ...read().apps, [programId]: { origin: home.origin, partition: kept ?? randomUUID() } });
    return { ok: true, opensAs: choiceOf(programId), retired: null, toClear: kept };
  }

  // Caveat: the key is 48 bits of a hash; two programs of one install sharing them (odds about
  // n²/2^49) would both open nothing, since a key that names two programs finds neither.
  function find(appId) {
    if (typeof appId !== "string" || !PROGRAM_APP.test(appId)) return null;
    const hits = Object.keys(read().apps).filter((programId) => programAppId(programId) === appId && entryOf(programId));
    if (hits.length !== 1) return null;
    const { origin, partition } = entryOf(hits[0]);
    return { programId: hits[0], origin, partition };
  }

  const partitions = () => Object.keys(read().apps).map(entryOf).filter(Boolean).map((entry) => entry.partition);

  /** The systemApps listing with each chosen program's opensAs, as a new object. */
  function decorate(view) {
    if (!view || !Array.isArray(view.apps)) return view;
    return { ...view, apps: view.apps.map((app) => (entryOf(app.id) ? { ...app, opensAs: choiceOf(app.id) } : app)) };
  }

  return { choiceOf, choose, find, partitions, decorate };
}

/** OR15: the bytes of the files under dir, links not followed; 0 for a folder that is not there.
 *  Caveat: stops after maxEntries names, so a partition holding more under-reports; it never
 *  counts a byte twice or one outside dir. */
export async function storageBytes(dir, { maxEntries = 50_000 } = {}) {
  let bytes = 0;
  let seen = 0;
  const pending = [dir];
  while (pending.length > 0 && seen < maxEntries) {
    const at = pending.pop();
    const entries = await fs.promises.readdir(at, { withFileTypes: true }).catch(() => []);
    for (const entry of entries) {
      seen += 1;
      if (seen > maxEntries) break;
      const file = path.join(at, entry.name);
      if (entry.isDirectory()) pending.push(file);
      else if (entry.isFile()) bytes += (await fs.promises.lstat(file).catch(() => ({ size: 0 }))).size;
    }
  }
  return bytes;
}
