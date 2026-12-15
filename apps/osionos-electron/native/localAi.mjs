// /api/ai/local/* in the files edition (groot ADR 0094). The main process holds the provider key
// and makes the only upstream call: the page sends messages, never a URL (L2), and gets back
// OpenAI-shaped deltas whatever the wire. Upstream text, headers and status lines never reach the
// page (L1, L8), and nothing here logs: a prompt, a reply or a key in a log is a leak (L11).
import { ApiError } from "./pageFiles.mjs";
import { validModel } from "./aiProvider.mjs";
import { readEvent, sseParser, upstreamRequest } from "./aiWire.mjs";
import { GUESS_LIMITS, guessRoutes } from "./localAiGuess.mjs";

// Caveat: wall-clock bounds. A provider that thinks for over 15 s before its first byte (a large
// reasoning model, a cold local model loading its weights) reads as provider_unreachable, and one
// silent for 60 s mid-answer is cut. Raise the limit passed to aiRoutes, not the guard.
export const LIMITS = Object.freeze({ bodyBytes: 1024 * 1024, firstByteMs: 15_000, idleMs: 60_000, totalMs: 300_000, upstreamBytes: 8 * 1024 * 1024 });

const ROLES = new Set(["system", "user", "assistant"]);
const json = (status, body) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const enc = new TextEncoder();
const frame = (content) => `data: ${JSON.stringify({ choices: [{ delta: { content } }] })}\n\n`;
const DONE = "data: [DONE]\n\n";
const FAILED = 'event: error\ndata: {"code":"provider_error"}\n\n';

function upstreamFailure(status) {
  if (status === 401 || status === 403) return { error: "provider_auth", status };
  if (status === 429) return { error: "provider_rate_limited", status };
  return { error: "provider_error", status };
}

// Exactly { messages, model? }: any other key (a url, a baseUrl, stream flags) is refused (L2).
function validChat(body) {
  const bad = (field) => { throw new ApiError(400, { error: "invalid_chat", field }); };
  if (!body || typeof body !== "object" || Array.isArray(body)) bad("body");
  if (Object.keys(body).some((k) => k !== "messages" && k !== "model")) bad("body");
  const { messages, model } = body;
  if (!Array.isArray(messages) || messages.length === 0) bad("messages");
  for (const m of messages) {
    const ok = m && typeof m === "object" && !Array.isArray(m) && Object.keys(m).length === 2 && ROLES.has(m.role) && typeof m.content === "string";
    if (!ok) bad("messages");
  }
  if (model !== undefined && !validModel(model)) bad("model");
  return { messages: messages.map(({ role, content }) => ({ role, content })), model };
}

// provider: aiProvider.mjs; readBody(request, maxBytes): localApi's body reader;
// guessCounter: localAiGuess's createDayCounter, file-backed in the app (LS38).
export function aiRoutes({ provider, readBody, limits = LIMITS, fetch = globalThis.fetch, guessLimits = GUESS_LIMITS, guessCounter }) {
  let busy = false;
  const guess = guessRoutes({ provider, readBody, counter: guessCounter, limits: guessLimits, fetch });

  async function chat(req) {
    const ask = validChat(await readBody(req, limits.bodyBytes));
    // LS35: a chat outranks a guess, so the guess gives way and never holds the chat slot.
    guess.abort();
    const creds = provider.credentials();
    if (!creds) return json(409, { error: "no_provider" });
    if (busy) return json(429, { error: "busy" });
    busy = true;

    const upstream = new AbortController();
    const stop = () => upstream.abort();
    let released = false;
    // A timeout frees the one-stream slot as well: a page that stops reading must not hold it.
    const expire = () => { stop(); release(); };
    let timer = null;
    const arm = (ms) => { clearTimeout(timer); if (!released) timer = setTimeout(expire, ms); };
    const total = setTimeout(expire, limits.totalMs);
    const release = () => {
      if (released) return;
      released = true;
      clearTimeout(timer);
      clearTimeout(total);
      req.signal?.removeEventListener("abort", onAbort);
      busy = false;
    };
    const onAbort = () => { stop(); release(); };
    req.signal?.addEventListener("abort", onAbort);
    if (req.signal?.aborted) { onAbort(); return json(499, { error: "aborted" }); }

    const { url, headers, body } = upstreamRequest(creds, { model: ask.model ?? creds.model, messages: ask.messages });
    let res;
    let reader;
    let first;
    arm(limits.firstByteMs);
    try {
      res = await fetch(url, { method: "POST", headers, body, redirect: "error", signal: upstream.signal });
      if (res.ok) {
        reader = res.body.getReader();
        first = await reader.read();
      }
    } catch {
      stop();
      release();
      return json(502, { error: "provider_unreachable" });
    }
    if (!res.ok) {
      res.body?.cancel().catch(() => {});
      stop();
      release();
      return json(502, upstreamFailure(res.status));
    }
    return new Response(eventStream({ reader, first, creds, limits, arm, stop, release }), { status: 200, headers: { "content-type": "text/event-stream", "cache-control": "no-store" } });
  }

  return {
    "GET /api/ai/local/provider": () => json(200, provider.status()),
    "PUT /api/ai/local/provider": async (req) => {
      const saved = await provider.save(await readBody(req, limits.bodyBytes));
      guess.resume();
      return json(200, saved);
    },
    "DELETE /api/ai/local/provider": () => { provider.clear(); return new Response(null, { status: 204 }); },
    "POST /api/ai/local/chat": chat,
    ...guess.routes,
  };
}

// Re-emits the upstream events as OpenAI deltas, one pull at a time, so a page that stops reading
// stops the upstream read too. Any failure (bad JSON, an error event, EOF without the wire's end
// marker, a timeout, the byte cap) ends with one error frame carrying a code and nothing else.
function eventStream({ reader, first, creds, limits, arm, stop, release }) {
  const parse = sseParser();
  const decoder = new TextDecoder();
  let pending = first;
  let bytes = 0;
  let finished = false;

  async function next() {
    if (pending) { const chunk = pending; pending = null; return chunk; }
    arm(limits.idleMs);
    return reader.read();
  }

  return new ReadableStream({
    async pull(controller) {
      let out = "";
      try {
        while (!out && !finished) {
          const chunk = await next();
          if (chunk.done) { out += FAILED; finished = true; break; }
          bytes += chunk.value.byteLength;
          if (bytes > limits.upstreamBytes) { out += FAILED; finished = true; break; }
          for (const event of parse(decoder.decode(chunk.value, { stream: true }))) {
            const read = readEvent(creds.wire, event);
            if (!read) continue;
            if (read.text) { out += frame(read.text); continue; }
            out += read.done ? DONE : FAILED;
            finished = true;
            break;
          }
        }
      } catch {
        out += FAILED;
        finished = true;
      }
      controller.enqueue(enc.encode(out));
      if (finished) { stop(); release(); controller.close(); }
    },
    cancel() { stop(); release(); },
  });
}
