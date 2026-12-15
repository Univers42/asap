// The two provider wires the files edition speaks (groot ADR 0094): the request main sends, and
// the server-sent events it reads back. Pure functions; localAi.mjs owns the network and bounds.

const ANTHROPIC_VERSION = "2023-06-01";
const ANTHROPIC_MAX_TOKENS = 4096;

// creds: provider.credentials(); a null key (a provider on this computer) sends no auth header.
export function upstreamRequest(creds, { model, messages }) {
  const headers = { "content-type": "application/json", accept: "text/event-stream" };
  if (creds.wire === "anthropic") {
    if (creds.apiKey) headers["x-api-key"] = creds.apiKey;
    headers["anthropic-version"] = ANTHROPIC_VERSION;
    const system = messages.filter((m) => m.role === "system").map((m) => m.content).join("\n\n");
    const body = { model, max_tokens: ANTHROPIC_MAX_TOKENS, stream: true, ...(system ? { system } : {}), messages: messages.filter((m) => m.role !== "system") };
    return { url: `${creds.baseUrl}/v1/messages`, headers, body: JSON.stringify(body) };
  }
  if (creds.apiKey) headers.authorization = `Bearer ${creds.apiKey}`;
  return { url: `${creds.baseUrl}/chat/completions`, headers, body: JSON.stringify({ model, messages, stream: true }) };
}

// Incremental SSE: feed text as it arrives, get back the complete events. Comment lines and ids
// are dropped; multi-line data is joined with "\n" as the spec says.
// Caveat: lines end at "\n" (a "\r\n" loses its "\r"); a lone "\r" line ending, which the spec
// allows and no provider we target sends, is not split and the event reads as malformed.
export function sseParser() {
  let buffer = "";
  let event = "";
  let data = [];
  return (text) => {
    buffer += text;
    const out = [];
    let newline;
    while ((newline = buffer.indexOf("\n")) !== -1) {
      const line = buffer.slice(0, newline).replace(/\r$/, "");
      buffer = buffer.slice(newline + 1);
      if (line === "") {
        if (data.length) out.push({ event: event || "message", data: data.join("\n") });
        event = "";
        data = [];
      } else if (line.startsWith("data:")) data.push(line.slice(5).replace(/^ /, ""));
      else if (line.startsWith("event:")) event = line.slice(6).trim();
    }
    return out;
  };
}

// One event → { text } | { done } | { error } | null (ignored). Throws on malformed JSON.
export function readEvent(wire, { event, data }) {
  if (wire === "anthropic") {
    const parsed = JSON.parse(data);
    const type = parsed?.type ?? event;
    if (type === "error" || event === "error") return { error: true };
    if (type === "message_stop") return { done: true };
    if (type === "content_block_delta" && parsed.delta?.type === "text_delta" && typeof parsed.delta.text === "string") return { text: parsed.delta.text };
    return null;
  }
  if (data === "[DONE]") return { done: true };
  const parsed = JSON.parse(data);
  if (event === "error" || parsed?.error) return { error: true };
  const content = parsed?.choices?.[0]?.delta?.content;
  return typeof content === "string" && content ? { text: content } : null;
}

// The launcher's guess (groot ADR 0114 LS34, LS39): the fixed prompt and the typed text, nothing
// else, at most 12 tokens and no stream. OpenRouter takes its own ordered fallback list (`models`);
// any other provider gets the first model named. OpenRouter also gets reasoning off: its free
// models spent all 12 tokens thinking and answered "" (12/12 reasoning tokens, 7 models, 2026-12-15).
// Caveat: OpenRouter refuses a `models` list over 3 (400, measured 2026-12-15), so a 4th and 5th
// saved model are never tried there; a model whose reasoning cannot be turned off (liquid/lfm-3,
// recursive/flint, meta/muse-ember, z-ai/glm, google/gemma-4 on 2026-12-15) fails the whole list with 400.
export const GUESS_PROMPT = "You complete search queries. Reply with only the characters that come right after the text: a few words, no quotes, no explanation. Start with a space when a new word starts.";
const GUESS_TOKENS = 12;
const GUESS_TEMPERATURE = 0.2;
export const OPENROUTER_HOST = "openrouter.ai";
const OPENROUTER_MODELS_MAX = 3;

export function guessRequest(creds, { models, text }) {
  const headers = { "content-type": "application/json", accept: "application/json" };
  const capped = { max_tokens: GUESS_TOKENS, temperature: GUESS_TEMPERATURE, stream: false };
  if (creds.wire === "anthropic") {
    if (creds.apiKey) headers["x-api-key"] = creds.apiKey;
    headers["anthropic-version"] = ANTHROPIC_VERSION;
    const body = { model: models[0], system: GUESS_PROMPT, messages: [{ role: "user", content: text }], ...capped };
    return { url: `${creds.baseUrl}/v1/messages`, headers, body: JSON.stringify(body) };
  }
  if (creds.apiKey) headers.authorization = `Bearer ${creds.apiKey}`;
  const pick = new URL(creds.baseUrl).host === OPENROUTER_HOST
    ? { models: models.slice(0, OPENROUTER_MODELS_MAX), reasoning: { enabled: false } }
    : { model: models[0] };
  const body = { ...pick, messages: [{ role: "system", content: GUESS_PROMPT }, { role: "user", content: text }], ...capped };
  return { url: `${creds.baseUrl}/chat/completions`, headers, body: JSON.stringify(body) };
}

// A parsed non-streamed answer → its text, or null when the shape is not the wire's.
export function readGuess(wire, parsed) {
  const text = wire === "anthropic"
    ? (Array.isArray(parsed?.content) ? parsed.content.find((c) => c?.type === "text")?.text : undefined)
    : parsed?.choices?.[0]?.message?.content;
  return typeof text === "string" ? text : null;
}
