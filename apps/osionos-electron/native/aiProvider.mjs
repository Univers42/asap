// The files edition's AI provider (groot ADR 0094): one wire, one base URL, one model and the
// owner's key, kept by the main process in a sealed 0600 file. The key is bound to the origin the
// owner confirmed (L3) and is never returned (L1): status() has no key field, and only the chat
// route reads credentials().
import { rmSync } from "node:fs";
import { ApiError } from "./pageFiles.mjs";

export const WIRES = Object.freeze(["openai", "anthropic"]);
const LOOPBACK = new Set(["localhost", "127.0.0.1", "[::1]"]);
const MODEL = /^[\w.:/@-]{1,128}$/;
const API_KEY = /^[\x20-\x7e]{1,4096}$/;

// The URL rule (L5): https anywhere, http only on this computer; no credentials, query or
// fragment. Refused on the raw text too, because WHATWG URL quietly repairs "\" and whitespace.
export function providerUrl(text) {
  if (typeof text !== "string" || text.length > 2048 || /[\s\x00-\x1f\x7f\\?#]/.test(text)) return null;
  const authority = /^[a-z][a-z\d+.-]*:\/\/([^/]+)/i.exec(text);
  if (!authority || authority[1].includes("@")) return null;
  let url;
  try { url = new URL(text); } catch { return null; }
  const loopback = LOOPBACK.has(url.hostname);
  if (!(url.protocol === "https:" || (url.protocol === "http:" && loopback))) return null;
  if (url.username || url.password || !url.hostname) return null;
  return { baseUrl: `${url.protocol}//${url.host}${url.pathname.replace(/\/+$/, "")}`, origin: url.origin, host: url.host, loopback };
}

export const validModel = (model) => typeof model === "string" && MODEL.test(model);

// Returns the provider with its parsed URL, or throws invalid_provider naming the first bad field.
function validProvider(input) {
  const bad = (field) => { throw new ApiError(400, { error: "invalid_provider", field }); };
  const { wire, baseUrl, model, apiKey } = input && typeof input === "object" ? input : {};
  if (!WIRES.includes(wire)) bad("wire");
  const url = providerUrl(baseUrl);
  if (!url) bad("baseUrl");
  if (!validModel(model)) bad("model");
  const absent = apiKey === undefined || apiKey === null || apiKey === "";
  if (!absent && !(typeof apiKey === "string" && API_KEY.test(apiKey))) bad("apiKey");
  return { wire, model, url, apiKey: absent ? null : apiKey };
}

// file: the JSON record; files: desktop-seal's sealedFiles(safeStorage); confirm({host, loopback})
// resolves true only when the owner chose this provider in the native dialog (L4).
export function createAiProvider({ file, files, confirm = async () => false }) {
  let pending = false;

  // Three states, because a keychain refusal is not an absent file (KA6): locked means the sealed
  // record is still there and save/clear must leave it alone. Both errors are swallowed whole —
  // the decrypt error's text and JSON.parse's message would quote the file, key included, into
  // whatever logs them. A corrupt or hand-edited record still reads as "not configured".
  function current() {
    let read;
    try { read = files.read(file); } catch { return { locked: true }; }
    if (!read) return { locked: false, record: null };
    try {
      const saved = validProvider(JSON.parse(read.text));
      return { locked: false, record: { ...saved, sealed: read.sealed } };
    } catch { return { locked: false, record: null }; }
  }

  function status({ locked, record } = current()) {
    if (locked) return { configured: false, locked: true, wire: null, baseUrl: null, model: null, sealed: true };
    if (!record) return { configured: false, locked: false, wire: null, baseUrl: null, model: null, sealed: files.sealed };
    return { configured: true, locked: false, wire: record.wire, baseUrl: record.url.baseUrl, model: record.model, sealed: record.sealed };
  }

  async function save(input) {
    const next = validProvider(input);
    if (pending) throw new ApiError(409, { error: "confirm_pending" });
    const before = current();
    // KA6: writing now would seal a new record over a key the keychain merely refused to open.
    if (before.locked) throw new ApiError(423, { error: "locked" });
    const sameOrigin = before.record?.url.origin === next.url.origin;
    const apiKey = next.apiKey ?? (sameOrigin ? before.record.apiKey : null);
    if (!apiKey && !next.url.loopback) throw new ApiError(400, { error: "key_required" });
    if (!sameOrigin) {
      pending = true;
      let yes;
      try { yes = await confirm({ host: next.url.host, loopback: next.url.loopback }); } finally { pending = false; }
      if (yes !== true) throw new ApiError(403, { error: "declined" });
    }
    const sealed = files.write(file, JSON.stringify({ wire: next.wire, baseUrl: next.url.baseUrl, model: next.model, apiKey }));
    return status({ locked: false, record: { ...next, apiKey, sealed } });
  }

  return {
    status: () => status(),
    save,
    clear() {
      if (current().locked) throw new ApiError(423, { error: "locked" });
      rmSync(file, { force: true });
    },
    // For the chat route only: never put this object in a response, a log or an error.
    credentials() {
      const { record = null } = current();
      return record && { wire: record.wire, baseUrl: record.url.baseUrl, model: record.model, apiKey: record.apiKey };
    },
  };
}
