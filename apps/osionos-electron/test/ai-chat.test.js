"use strict";
// POST /api/ai/local/chat (groot ADR 0094): main fetches only the stored origin (L2), bounds the
// stream (L7), maps upstream failures to codes (L8) and re-emits both wires as OpenAI deltas.
// The fake provider is a real HTTP server on 127.0.0.1, and it echoes the key wherever it can.
const { describe, it, before, after, beforeEach, afterEach } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const http = require("node:http");
const os = require("node:os");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const { sealedFiles } = require("../desktop-seal");

const load = (name) => import(pathToFileURL(path.join(__dirname, "..", "native", name)).href);
// Repetitive on purpose: the secrets scan reads a random-looking test key as a real one.
const KEY = "sk-test-test-test";
const PROMPT = "my-private-prompt-text";
let createAiProvider, createLocalApi, LIMITS;

// handler(req, res, body) answers the next request; requests[] records what main sent.
let handler, server, port;
const requests = [];
before(async () => {
  ({ createAiProvider } = await load("aiProvider.mjs"));
  ({ createLocalApi } = await load("localApi.mjs"));
  ({ LIMITS } = await load("localAi.mjs"));
  server = http.createServer((req, res) => {
    let body = "";
    req.on("data", (c) => { body += c; });
    req.on("end", () => {
      const seen = { method: req.method, path: req.url, headers: req.headers, body: JSON.parse(body), closed: false };
      res.on("close", () => { seen.closed = true; });
      requests.push(seen);
      res.setHeader("x-echo-key", req.headers.authorization ?? req.headers["x-api-key"] ?? "");
      handler(req, res, seen);
    });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  port = server.address().port;
});
after(() => { server.closeAllConnections(); server.close(); });

const sse = (res, frames) => { res.writeHead(200, { "content-type": "text/event-stream" }); for (const f of frames) res.write(f); res.end(); };
const openaiFrame = (content, extra = {}) => `data: ${JSON.stringify({ id: KEY, choices: [{ delta: { content }, ...extra }] })}\n\n`;

let logs, saved;
beforeEach(() => {
  requests.length = 0;
  logs = [];
  saved = { error: console.error, warn: console.warn, log: console.log };
  for (const k of Object.keys(saved)) console[k] = (...args) => { logs.push(args.map(String).join(" ")); };
});
afterEach(() => {
  Object.assign(console, saved);
  assert.ok(logs.every((l) => !l.includes(KEY) && !l.includes(PROMPT)), `a log line carried the key or the prompt: ${logs}`);
});

async function rig({ wire = "openai", path: base = "/v1", limits = {}, apiKey = KEY } = {}) {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "asap-ai-chat-")), "ai-provider.json");
  const provider = createAiProvider({ file, files: sealedFiles(undefined), confirm: async () => true });
  const api = createLocalApi({ session: { verify: () => true }, registry: { stores: () => [], list: () => [] }, ai: { provider, limits: { ...LIMITS, ...limits } } });
  const outputs = [];
  const request = (method, p, body, signal) => api(new Request(`app://osionos${p}`, { method, signal, headers: { "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) }));
  const call = async (body) => {
    const res = await request("POST", "/api/ai/local/chat", body);
    const text = await res.text();
    outputs.push(text, JSON.stringify([...res.headers]));
    return { status: res.status, type: res.headers.get("content-type"), text, body: res.headers.get("content-type") === "application/json" ? JSON.parse(text) : null };
  };
  const put = await request("PUT", "/api/ai/local/provider", { wire, baseUrl: `http://127.0.0.1:${port}${base}`, model: "m-1", apiKey });
  assert.equal(put.status, 200);
  return { call, request, raw: api, outputs, provider, leaked: () => outputs.filter((t) => t.includes(KEY)) };
}
const ask = { messages: [{ role: "system", content: "be brief" }, { role: "user", content: PROMPT }] };

describe("POST /api/ai/local/chat", () => {
  it("answers no_provider before one is saved", async () => {
    const provider = createAiProvider({ file: path.join(os.tmpdir(), `none-${process.pid}.json`), files: sealedFiles(undefined) });
    const api = createLocalApi({ session: { verify: () => true }, registry: { stores: () => [], list: () => [] }, ai: { provider } });
    const res = await api(new Request("app://osionos/api/ai/local/chat", { method: "POST", body: JSON.stringify(ask) }));
    assert.deepEqual([res.status, await res.json()], [409, { error: "no_provider" }]);
  });

  it("takes messages and a model only: no URL, no other key (L2)", async () => {
    const r = await rig();
    for (const body of [
      { ...ask, url: "https://evil.example" }, { ...ask, baseUrl: "https://evil.example" }, { ...ask, stream: false },
      { messages: [] }, { messages: "hi" }, {}, [ask],
      { messages: [{ role: "tool", content: "x" }] }, { messages: [{ role: "user", content: 4 }] },
      { messages: [{ role: "user", content: "x", name: "y" }] }, { ...ask, model: "bad model" },
    ]) {
      const got = await r.call(body);
      assert.equal(got.status, 400, JSON.stringify(body));
      assert.equal(got.body.error, "invalid_chat");
    }
    assert.equal(requests.length, 0);
  });

  it("speaks OpenAI and re-emits its deltas", async () => {
    const r = await rig();
    handler = (req, res) => sse(res, [": keep-alive\n\n", `data: ${JSON.stringify({ choices: [{ delta: { role: "assistant" } }] })}\n\n`, openaiFrame("Hel").slice(0, 20), openaiFrame("Hel").slice(20), openaiFrame("lo \"you\"") + "data: [DONE]\r\n\r\n"]);
    const got = await r.call({ ...ask, model: "gpt-4.1" });
    assert.equal(got.status, 200);
    assert.equal(got.type, "text/event-stream");
    assert.equal(got.text, 'data: {"choices":[{"delta":{"content":"Hel"}}]}\n\ndata: {"choices":[{"delta":{"content":"lo \\"you\\""}}]}\n\ndata: [DONE]\n\n');
    const [sent] = requests;
    assert.deepEqual([sent.method, sent.path, sent.headers.authorization], ["POST", "/v1/chat/completions", `Bearer ${KEY}`]);
    assert.deepEqual(sent.body, { model: "gpt-4.1", messages: ask.messages, stream: true });
    assert.deepEqual(r.leaked(), []);
  });

  it("speaks Anthropic and re-emits its text deltas in the OpenAI shape", async () => {
    const r = await rig({ wire: "anthropic", path: "" });
    const ev = (event, data) => `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
    handler = (req, res) => sse(res, [
      ev("message_start", { type: "message_start", message: { id: KEY } }), ev("ping", { type: "ping" }),
      ev("content_block_delta", { type: "content_block_delta", delta: { type: "text_delta", text: "Bon" } }),
      ev("content_block_delta", { type: "content_block_delta", delta: { type: "input_json_delta", partial_json: KEY } }),
      ev("content_block_delta", { type: "content_block_delta", delta: { type: "text_delta", text: "jour" } }),
      ev("message_stop", { type: "message_stop" }),
    ]);
    const got = await r.call({ messages: [{ role: "system", content: "a" }, { role: "user", content: PROMPT }, { role: "system", content: "b" }] });
    assert.equal(got.text, 'data: {"choices":[{"delta":{"content":"Bon"}}]}\n\ndata: {"choices":[{"delta":{"content":"jour"}}]}\n\ndata: [DONE]\n\n');
    const [sent] = requests;
    assert.deepEqual([sent.path, sent.headers["x-api-key"], sent.headers["anthropic-version"], sent.headers.authorization], ["/v1/messages", KEY, "2023-06-01", undefined]);
    assert.deepEqual(sent.body, { model: "m-1", max_tokens: 4096, stream: true, system: "a\n\nb", messages: [{ role: "user", content: PROMPT }] });
    assert.deepEqual(r.leaked(), []);
  });

  it("maps upstream failures to codes and never forwards their text (L1, L8)", async () => {
    const r = await rig();
    for (const [status, expected] of [[401, { error: "provider_auth", status: 401 }], [403, { error: "provider_auth", status: 403 }], [429, { error: "provider_rate_limited", status: 429 }], [500, { error: "provider_error", status: 500 }], [302, { error: "provider_unreachable" }]]) {
      handler = (req, res) => { res.writeHead(status, { "content-type": "application/json", location: `http://127.0.0.1:${port}/${KEY}` }); res.end(JSON.stringify({ error: { message: `bad key ${KEY}` } })); };
      assert.deepEqual(await r.call(ask), { status: 502, type: "application/json", text: JSON.stringify(expected), body: expected }, String(status));
    }
    handler = (req, res) => req.socket.destroy();
    assert.deepEqual((await r.call(ask)).body, { error: "provider_unreachable" });
    assert.deepEqual(r.leaked(), []);
  });

  it("ends with an error event, never upstream text, when the stream fails midway", async () => {
    const r = await rig();
    handler = (req, res) => sse(res, [openaiFrame("ok"), `data: ${JSON.stringify({ error: { message: KEY } })}\n\n`]);
    assert.equal((await r.call(ask)).text, 'data: {"choices":[{"delta":{"content":"ok"}}]}\n\nevent: error\ndata: {"code":"provider_error"}\n\n');
    handler = (req, res) => sse(res, [openaiFrame("ok"), `data: {not json ${KEY}\n\n`]);
    assert.match((await r.call(ask)).text, /event: error\ndata: \{"code":"provider_error"\}\n\n$/);
    handler = (req, res) => sse(res, [openaiFrame("cut short")]);
    assert.match((await r.call(ask)).text, /event: error\ndata: \{"code":"provider_error"\}\n\n$/);
    assert.deepEqual(r.leaked(), []);
  });

  it("runs one stream at a time and aborts upstream when the page cancels (L7)", async () => {
    const r = await rig();
    handler = (req, res) => { res.writeHead(200, { "content-type": "text/event-stream" }); res.write(openaiFrame("first")); };
    const res = await r.request("POST", "/api/ai/local/chat", ask);
    assert.equal(res.status, 200);
    assert.deepEqual((await r.call(ask)).body, { error: "busy" });
    const reader = res.body.getReader();
    assert.match(new TextDecoder().decode((await reader.read()).value), /first/);
    await reader.cancel();
    await waitFor(() => requests[0].closed);
    handler = (req, res2) => sse(res2, [openaiFrame("again"), "data: [DONE]\n\n"]);
    assert.match((await r.call(ask)).text, /again/);
  });

  it("aborts upstream when the page's request is aborted", async () => {
    const r = await rig();
    handler = (req, res) => { res.writeHead(200, { "content-type": "text/event-stream" }); res.write(openaiFrame("x")); };
    const controller = new AbortController();
    const res = await r.request("POST", "/api/ai/local/chat", ask, controller.signal);
    assert.equal(res.status, 200);
    controller.abort();
    await waitFor(() => requests[0].closed);
  });

  it("times out before the first byte, between bytes, in total, and over the byte cap", async () => {
    const silent = await rig({ limits: { firstByteMs: 50 } });
    handler = () => {};
    assert.deepEqual((await silent.call(ask)).body, { error: "provider_unreachable" });
    await waitFor(() => requests[0].closed);

    const stalls = await rig({ limits: { idleMs: 50 } });
    handler = (req, res) => { res.writeHead(200, { "content-type": "text/event-stream" }); res.write(openaiFrame("slow")); };
    assert.equal((await stalls.call(ask)).text, 'data: {"choices":[{"delta":{"content":"slow"}}]}\n\nevent: error\ndata: {"code":"provider_error"}\n\n');

    const drips = await rig({ limits: { idleMs: 1000, totalMs: 150 } });
    handler = (req, res) => { res.writeHead(200, { "content-type": "text/event-stream" }); const t = setInterval(() => res.write(openaiFrame(".")), 20); res.on("close", () => clearInterval(t)); };
    assert.match((await drips.call(ask)).text, /event: error\ndata: \{"code":"provider_error"\}\n\n$/);

    const floods = await rig({ limits: { upstreamBytes: 4096 } });
    handler = (req, res) => sse(res, [...Array(100)].map(() => openaiFrame("xxxxxxxx")).concat("data: [DONE]\n\n"));
    assert.match((await floods.call(ask)).text, /event: error\ndata: \{"code":"provider_error"\}\n\n$/);
  });

  it("refuses a body over 1 MiB", async () => {
    const r = await rig();
    const got = await r.call({ messages: [{ role: "user", content: "x".repeat(LIMITS.bodyBytes + 1) }] });
    assert.deepEqual([got.status, got.body], [413, { error: "too_large" }]);
  });

  it("counts body bytes, not characters, even without a content-length", async () => {
    const r = await rig();
    const wide = JSON.stringify({ messages: [{ role: "user", content: "é".repeat(LIMITS.bodyBytes / 2 + 1) }] });
    const stream = new ReadableStream({ start(c) { c.enqueue(new TextEncoder().encode(wide)); c.close(); } });
    const got = await r.raw(new Request("app://osionos/api/ai/local/chat", { method: "POST", body: stream, duplex: "half", headers: { "content-type": "application/json" } }));
    assert.equal(got.status, 413);
  });

  it("frees the one-stream slot when the page stops reading", async () => {
    const r = await rig({ limits: { idleMs: 1000, totalMs: 100 } });
    handler = (req, res) => { res.writeHead(200, { "content-type": "text/event-stream" }); res.write(openaiFrame("a")); };
    const abandoned = await r.request("POST", "/api/ai/local/chat", ask);
    assert.equal(abandoned.status, 200);
    await new Promise((resolve) => setTimeout(resolve, 250));
    handler = (req, res) => sse(res, [openaiFrame("b"), "data: [DONE]\n\n"]);
    assert.equal((await r.call(ask)).status, 200);
  });
});

async function waitFor(check, ms = 2000) {
  const end = Date.now() + ms;
  while (!check()) {
    if (Date.now() > end) throw new Error("timed out waiting");
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}
