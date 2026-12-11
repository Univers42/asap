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
