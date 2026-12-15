// POST /api/ai/local/guess (groot ADR 0114 LS32–LS45): the launcher's opt-in gray-text guess. It
// is not a chat and not a run: its own slot (LS35), only the typed text upstream (LS39), quotas
// counted here where the page cannot reset them (LS38), and nothing logged (LS42).
// Caveat: an abort (a newer guess, a chat, the page dropping the request) saves output tokens only;
// a remote provider has already billed the prompt by the time the abort lands (LS37).
import { readFileSync, writeFileSync } from "node:fs";
import webSuggest from "../desktop-web-suggest.js";
import { ApiError } from "./pageFiles.mjs";
import { GUESS_PROMPT, OPENROUTER_HOST, guessRequest, readGuess } from "./aiWire.mjs";

const { UNSAFE, readCapped } = webSuggest;

// Caveat: perDay is 40, not ADR 0114's 300 — an OpenRouter free key allows about 50 requests a
// day (owner's ruling 2026-12-14), and a paid key is held to the same 40. Raise it here.
export const GUESS_LIMITS = Object.freeze({ bodyBytes: 4096, timeoutMs: 1500, perMinute: 20, perDay: 40, upstreamBytes: 64 * 1024, now: Date.now });
// The three fastest free models that answer with reasoning off, measured 2026-12-15 on a 12-token
// guess: 0.25–0.33 s, 0.23–0.56 s and 0.40–0.56 s round trips.
export const OPENROUTER_FREE = Object.freeze(["nvidia/nemotron-3.5-lightning:free", "nvidia/nemotron-3-nano-omni-30b-a3b-reasoning:free", "nvidia/nemotron-3.5-super-vl:free"]);
const MINUTE_MS = 60_000;
const MAX_GUESS = 80;
const STOPS = new Set(["provider_auth", "provider_rate_limited"]);

const json = (status, body) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

// Today's sent-guess count, kept in a file when given one so a restart does not reset the cap.
// Caveat: the day is the UTC day, so the cap resets at UTC midnight, not local midnight; a clock
// set back a day restarts the count, and an unreadable file reads as 0 sent today.
export function createDayCounter({ file = null, now = Date.now } = {}) {
  const day = () => new Date(now()).toISOString().slice(0, 10);
  let saved = { day: "", count: 0 };
  if (file) {
    try {
      const read = JSON.parse(readFileSync(file, "utf8"));
      if (typeof read?.day === "string" && Number.isSafeInteger(read.count)) saved = read;
    } catch { /* absent or unreadable: nothing sent today */ }
  }
  const today = () => (saved.day === day() ? saved.count : 0);
  return {
    today,
    bump() {
      saved = { day: day(), count: today() + 1 };
      // A failed write still caps this run: the count in memory is what quota() reads.
      if (file) try { writeFileSync(file, JSON.stringify(saved), { mode: 0o600 }); } catch { /* kept in memory */ }
      return saved.count;
    },
  };
}

// Exactly { text, queryId }; the same text rule the launcher applies before sending (LS36).
function validAsk(body) {
  const ok = body && typeof body === "object" && !Array.isArray(body) && Object.keys(body).length === 2
    && typeof body.text === "string" && body.text.length >= 12 && body.text.length <= 200
    && body.text.trim().split(/\s+/).length >= 3 && Number.isSafeInteger(body.queryId);
  if (!ok) throw new ApiError(400, { error: "invalid_guess" });
  return { text: body.text, queryId: body.queryId };
}

// LS40: the first line, no control or bidi characters, the echoed text dropped, 80 characters.
// A small model sometimes answers with a piece of its own prompt (2 of 3 tries on 2026-12-15).
// Caveat: a real completion that happens to be 8+ characters of the prompt is dropped too.
function cleanGuess(raw, text) {
  let line = raw.split("\n", 1)[0].replace(UNSAFE, "");
  if (line.toLowerCase().startsWith(text.toLowerCase())) line = line.slice(text.length);
  const said = line.trim().toLowerCase();
  if (said.length >= 8 && GUESS_PROMPT.toLowerCase().includes(said)) return "";
  return line.trimEnd().slice(0, MAX_GUESS);
}

const modelsFor = (settings, creds) => (settings.models.length ? settings.models : settings.host === OPENROUTER_HOST ? [...OPENROUTER_FREE] : [creds.model]);

// provider: aiProvider.mjs; counter: createDayCounter(). abort() cancels the guess in flight and
// resume() lifts a session stop (LS44); aiRoutes calls them on a chat and on a provider save.
export function guessRoutes({ provider, readBody, counter = createDayCounter(), limits = GUESS_LIMITS, fetch = globalThis.fetch }) {
  let inFlight = null;
  let stopped = false;
  const sentAt = [];

  const abort = () => { inFlight?.abort(); inFlight = null; };
  const quota = () => {
    while (sentAt.length && limits.now() - sentAt[0] >= MINUTE_MS) sentAt.shift();
    if (counter.today() >= limits.perDay) return "day";
    return sentAt.length >= limits.perMinute ? "minute" : null;
  };

  async function guess(req) {
    const { text, queryId } = validAsk(await readBody(req, limits.bodyBytes));
    const creds = provider.credentials();
    const settings = creds && provider.guess();
    if (!settings) return json(409, { error: "no_provider" });
    if (!settings.on) return json(409, { error: "guess_off" });
    if (stopped) return json(409, { error: "guess_stopped" });
    const until = quota();
    if (until) return json(429, { error: "guess_quota", until });

    abort();
    const upstream = new AbortController();
    inFlight = upstream;
    sentAt.push(limits.now());
    counter.bump();
    let late = false;
    const timer = setTimeout(() => { late = true; upstream.abort(); }, limits.timeoutMs);
    const onAbort = () => upstream.abort();
    req.signal?.addEventListener("abort", onAbort);
    try {
      const { url, headers, body } = guessRequest(creds, { models: modelsFor(settings, creds), text });
      const res = await fetch(url, { method: "POST", headers, body, redirect: "error", signal: upstream.signal });
      if (!res.ok) {
        res.body?.cancel().catch(() => {});
        const error = res.status === 401 || res.status === 403 ? "provider_auth" : res.status === 429 ? "provider_rate_limited" : "provider_error";
        if (STOPS.has(error)) stopped = true;
        return json(502, { error });
      }
      const raw = res.body ? await readCapped(res.body, limits.upstreamBytes) : null;
      let read = null;
      try { read = raw === null ? null : readGuess(creds.wire, JSON.parse(raw)); } catch { /* malformed: provider_error */ }
      if (read === null) return json(502, { error: "provider_error" });
      return json(200, { queryId, guess: cleanGuess(read, text) });
    } catch {
      if (late) return json(504, { error: "too_slow" });
      return json(upstream.signal.aborted ? 499 : 502, { error: upstream.signal.aborted ? "aborted" : "provider_unreachable" });
    } finally {
      clearTimeout(timer);
      req.signal?.removeEventListener("abort", onAbort);
      if (inFlight === upstream) inFlight = null;
    }
  }

  function settingsView() {
    const creds = provider.credentials();
    const settings = creds && provider.guess();
    const base = { today: counter.today(), perDay: limits.perDay };
    if (!settings) return { on: false, models: [], using: [], host: null, ...base };
    return { on: settings.on, models: settings.models, using: modelsFor(settings, creds), host: settings.host, ...base };
  }

  return {
    abort,
    resume: () => { stopped = false; },
    routes: {
      "POST /api/ai/local/guess": guess,
      "GET /api/ai/local/guess/settings": () => json(200, settingsView()),
      "PUT /api/ai/local/guess/settings": async (req) => {
        provider.saveGuess(await readBody(req, limits.bodyBytes));
        stopped = false;
        return json(200, settingsView());
      },
    },
  };
}
