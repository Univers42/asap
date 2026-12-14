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
// The launcher's guess (groot ADR 0114 LS33): off until the owner turns it on, at most 5 models.
const GUESS_OFF = Object.freeze({ on: false, models: Object.freeze([]) });
const GUESS_MODELS = 5;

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

// Exactly { on, models }: a boolean and up to 5 distinct model names; null when anything else.
export function validGuess(input) {
  if (!input || typeof input !== "object" || Array.isArray(input)) return null;
  const { on, models } = input;
  if (Object.keys(input).length !== 2 || typeof on !== "boolean" || !Array.isArray(models)) return null;
  if (models.length > GUESS_MODELS || !models.every(validModel) || new Set(models).size !== models.length) return null;
  return { on, models: [...models] };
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
      const parsed = JSON.parse(read.text);
      const saved = validProvider(parsed);
      return { locked: false, record: { ...saved, guess: validGuess(parsed.guess) ?? GUESS_OFF, sealed: read.sealed } };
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
    // A new origin is a new provider: the guess goes back to off rather than spend there unasked.
    const guess = sameOrigin ? before.record.guess : GUESS_OFF;
    const sealed = write({ ...next, apiKey, guess });
    return status({ locked: false, record: { ...next, apiKey, guess, sealed } });
  }

  const write = (record) => files.write(file, JSON.stringify({ wire: record.wire, baseUrl: record.url.baseUrl, model: record.model, apiKey: record.apiKey, guess: record.guess }));

  // The origin is unchanged, so no confirm: the owner already chose where this text may go (L4).
  function saveGuess(input) {
    const guess = validGuess(input);
    if (!guess) throw new ApiError(400, { error: "invalid_guess_settings" });
    const { locked, record } = current();
    if (locked) throw new ApiError(423, { error: "locked" });
    if (!record) throw new ApiError(409, { error: "no_provider" });
    write({ ...record, guess });
    return guess;
  }

  return {
    status: () => status(),
    save,
    saveGuess,
    // { on, models, host } for the guess route, null with no provider (or a locked keychain).
    guess() {
      const { record = null } = current();
      return record && { on: record.guess.on, models: [...record.guess.models], host: record.url.host };
    },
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
