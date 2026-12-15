"use strict";
// POST /api/ai/local/guess (groot ADR 0114 LS32–LS45): an opt-in gray-text guess from the owner's
// provider. Its own slot (LS35), a 2-message body capped at 12 tokens (LS34, LS39), quotas held in
// main (LS38), a 1500 ms drop (LS41), a session stop on 401/403/429 (LS44) and no logging (LS42).
// The upstream is a stub HTTP server on 127.0.0.1; no real key appears anywhere.
const { describe, it, before, after, beforeEach, afterEach } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const http = require("node:http");
const os = require("node:os");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const { sealedFiles } = require("../desktop-seal");

const load = (name) => import(pathToFileURL(path.join(__dirname, "..", "native", name)).href);
const KEY = "sk-test-test-test";
const TEXT = "weather in paris tomorrow";
const PROMPT = "You complete search queries. Reply with only the characters that come right after the text: a few words, no quotes, no explanation. Start with a space when a new word starts.";
let createAiProvider, createLocalApi, guessRequest, readGuess, createDayCounter, GUESS_LIMITS, OPENROUTER_FREE;

let handler, server, port;
const requests = [];
before(async () => {
  ({ createAiProvider } = await load("aiProvider.mjs"));
  ({ createLocalApi } = await load("localApi.mjs"));
  ({ guessRequest, readGuess } = await load("aiWire.mjs"));
  ({ createDayCounter, GUESS_LIMITS, OPENROUTER_FREE } = await load("localAiGuess.mjs"));
  server = http.createServer((req, res) => {
    let body = "";
    req.on("data", (c) => { body += c; });
    req.on("end", () => {
      const seen = { path: req.url, headers: req.headers, body: JSON.parse(body), closed: false };
      res.on("close", () => { seen.closed = true; });
      requests.push(seen);
      handler(req, res, seen);
    });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  port = server.address().port;
});
after(() => { server.closeAllConnections(); server.close(); });

const reply = (content) => (req, res) => { res.writeHead(200, { "content-type": "application/json" }); res.end(JSON.stringify({ choices: [{ message: { content } }] })); };
const later = (ms, fn) => (req, res, seen) => setTimeout(() => fn(req, res, seen), ms);

let logs, saved;
beforeEach(() => {
  requests.length = 0;
  logs = [];
  saved = { error: console.error, warn: console.warn, log: console.log };
  for (const k of Object.keys(saved)) console[k] = (...args) => { logs.push(args.map(String).join(" ")); };
});
afterEach(() => {
  Object.assign(console, saved);
  assert.deepEqual(logs, [], "the guess route logs nothing (LS42)");
});

async function rig({ limits = {}, counter, on = true, models = [] } = {}) {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "asap-ai-guess-")), "ai-provider.json");
  const provider = createAiProvider({ file, files: sealedFiles(undefined), confirm: async () => true });
  const api = createLocalApi({ session: { verify: () => true }, registry: { stores: () => [], list: () => [] }, ai: { provider, guessLimits: { ...GUESS_LIMITS, ...limits }, guessCounter: counter } });
  const call = async (method, p, body) => {
    const res = await api(new Request(`app://osionos${p}`, { method, headers: { "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) }));
    const text = await res.text();
    assert.ok(!text.includes(KEY), "a response carried the key");
    return { status: res.status, body: res.headers.get("content-type") === "application/json" ? JSON.parse(text) : text || null };
  };
  const put = await call("PUT", "/api/ai/local/provider", { wire: "openai", baseUrl: `http://127.0.0.1:${port}/v1`, model: "m-1", apiKey: KEY });
  assert.equal(put.status, 200);
  if (on) assert.equal((await call("PUT", "/api/ai/local/guess/settings", { on, models })).status, 200);
  return { call, provider, file, guess: (text = TEXT, queryId = 1) => call("POST", "/api/ai/local/guess", { text, queryId }) };
}

describe("the guess wire (LS34, LS39)", () => {
  const openai = { wire: "openai", baseUrl: "https://api.example.com/v1", model: "m-1", apiKey: KEY };
  it("sends exactly the system prompt and the typed text, 12 tokens, no stream", () => {
    const sent = guessRequest(openai, { models: ["m-2"], text: TEXT });
    assert.equal(sent.url, "https://api.example.com/v1/chat/completions");
    assert.deepEqual(JSON.parse(sent.body), { model: "m-2", messages: [{ role: "system", content: PROMPT }, { role: "user", content: TEXT }], max_tokens: 12, temperature: 0.2, stream: false });
    assert.equal(sent.headers.accept, "application/json");
  });
  it("hands OpenRouter its own fallback list, at most 3 models, with reasoning off", () => {
    const sent = JSON.parse(guessRequest({ ...openai, baseUrl: "https://openrouter.ai/api/v1" }, { models: ["a", "b", "c", "d", "e"], text: TEXT }).body);
    assert.deepEqual([sent.model, sent.models, sent.reasoning, sent.max_tokens, sent.messages.length], [undefined, ["a", "b", "c"], { enabled: false }, 12, 2]);
  });
  it("caps the Anthropic wire at 12 tokens too, the prompt as its system field", () => {
    const sent = guessRequest({ ...openai, wire: "anthropic", baseUrl: "https://api.anthropic.com" }, { models: ["claude-x"], text: TEXT });
    assert.equal(sent.url, "https://api.anthropic.com/v1/messages");
    assert.deepEqual(JSON.parse(sent.body), { model: "claude-x", system: PROMPT, messages: [{ role: "user", content: TEXT }], max_tokens: 12, temperature: 0.2, stream: false });
  });
  it("reads the text of either wire's answer, and nothing from a malformed one", () => {
    assert.equal(readGuess("openai", { choices: [{ message: { content: " sunny" } }] }), " sunny");
    assert.equal(readGuess("anthropic", { content: [{ type: "text", text: " sunny" }] }), " sunny");
    assert.equal(readGuess("openai", { choices: [] }), null);
    assert.equal(readGuess("anthropic", { content: "x" }), null);
  });
});

describe("POST /api/ai/local/guess", () => {
  it("is off until the owner turns it on (LS33), and refuses with no provider", async () => {
    const r = await rig({ on: false });
    assert.deepEqual(await r.guess(), { status: 409, body: { error: "guess_off" } });
    const none = createLocalApi({ session: { verify: () => true }, registry: { stores: () => [], list: () => [] }, ai: { provider: createAiProvider({ file: path.join(os.tmpdir(), `none-${process.pid}.json`), files: sealedFiles(undefined) }) } });
    const res = await none(new Request("app://osionos/api/ai/local/guess", { method: "POST", body: JSON.stringify({ text: TEXT, queryId: 1 }) }));
    assert.deepEqual([res.status, await res.json()], [409, { error: "no_provider" }]);
    assert.equal(requests.length, 0);
  });

  it("takes exactly {text, queryId}: 12–200 characters, 3 words (LS36, LS39)", async () => {
    const r = await rig();
    for (const body of [{ text: TEXT }, { text: TEXT, queryId: 1, pageId: "p" }, { text: TEXT, queryId: "1" }, { text: "a b c", queryId: 1 }, { text: "twowords only!!", queryId: 1 }, { text: `a b ${"c".repeat(200)}`, queryId: 1 }, { text: 4, queryId: 1 }]) {
      const got = await r.call("POST", "/api/ai/local/guess", body);
      assert.deepEqual(got, { status: 400, body: { error: "invalid_guess" } }, JSON.stringify(body));
    }
    assert.equal(requests.length, 0);
  });

  it("answers the cleaned continuation, one line, no control or bidi, 80 characters (LS40)", async () => {
    const r = await rig();
    handler = reply(`WEATHER IN PARIS TOMORROW sunny\u202e and\u0007 warm\nignore this`);
    assert.deepEqual(await r.guess(), { status: 200, body: { queryId: 1, guess: " sunny and warm" } });
    handler = reply(` ${"x".repeat(200)}`);
    assert.equal((await r.guess(TEXT, 2)).body.guess.length, 80);
    handler = reply(" a few words, no quotes, no explanation. Start with");
    assert.equal((await r.guess(TEXT, 3)).body.guess, "", "a guess that repeats the prompt is no guess");
    const [sent] = requests;
    assert.deepEqual([sent.path, sent.headers.authorization, sent.body.messages.length, sent.body.max_tokens, sent.body.model], ["/v1/chat/completions", `Bearer ${KEY}`, 2, 12, "m-1"]);
  });

  it("uses the owner's first guess model off OpenRouter", async () => {
    const r = await rig({ models: ["small-1", "small-2"] });
    handler = reply(" x");
    await r.guess();
    assert.deepEqual([requests[0].body.model, requests[0].body.models], ["small-1", undefined]);
  });

  it("has its own slot: a chat during a guess aborts the guess and gets 200 (LS35, LS37)", async () => {
    const r = await rig();
    handler = later(300, reply(" late"));
    const pending = r.guess();
    await new Promise((resolve) => setTimeout(resolve, 50));
    handler = (req, res) => { res.writeHead(200, { "content-type": "text/event-stream" }); res.end(`data: ${JSON.stringify({ choices: [{ delta: { content: "hi" } }] })}\n\ndata: [DONE]\n\n`); };
    const chat = await r.call("POST", "/api/ai/local/chat", { messages: [{ role: "user", content: "hello" }] });
    assert.deepEqual([chat.status, chat.body.includes("hi")], [200, true]);
    assert.deepEqual(await pending, { status: 499, body: { error: "aborted" } });
  });

  it("keeps one guess in flight: a newer one aborts the older", async () => {
    const r = await rig();
    handler = later(200, reply(" a"));
    const first = r.guess(TEXT, 1);
    await new Promise((resolve) => setTimeout(resolve, 30));
    handler = reply(" b");
    const second = await r.guess(TEXT, 2);
    assert.deepEqual([await first, second], [{ status: 499, body: { error: "aborted" } }, { status: 200, body: { queryId: 2, guess: " b" } }]);
  });

  it("drops a guess slower than the budget (LS41)", async () => {
    const r = await rig({ limits: { timeoutMs: 60 } });
    handler = later(250, reply(" slow"));
    assert.deepEqual(await r.guess(), { status: 504, body: { error: "too_slow" } });
  });

  for (const [status, code] of [[401, "provider_auth"], [403, "provider_auth"], [429, "provider_rate_limited"]]) {
    it(`stops for the session on ${status} until the settings are saved again (LS44)`, async () => {
      const r = await rig();
      handler = (req, res) => { res.writeHead(status); res.end(KEY); };
      assert.deepEqual(await r.guess(), { status: 502, body: { error: code } });
      assert.deepEqual(await r.guess(), { status: 409, body: { error: "guess_stopped" } });
      assert.equal(requests.length, 1);
      assert.equal((await r.call("PUT", "/api/ai/local/guess/settings", { on: true, models: [] })).status, 200);
      handler = reply(" back");
      assert.equal((await r.guess()).status, 200);
    });
  }

  it("holds the per-minute and per-day quotas in main (LS38)", async () => {
    let clock = Date.parse("2026-12-14T10:00:00Z");
    const counter = createDayCounter({ now: () => clock });
    const r = await rig({ limits: { perMinute: 2, perDay: 3, now: () => clock }, counter });
    handler = reply(" ok");
    assert.equal((await r.guess()).status, 200);
    assert.equal((await r.guess()).status, 200);
    assert.deepEqual(await r.guess(), { status: 429, body: { error: "guess_quota", until: "minute" } });
    clock += 61_000;
    assert.equal((await r.guess()).status, 200);
    clock += 61_000;
    assert.deepEqual(await r.guess(), { status: 429, body: { error: "guess_quota", until: "day" } });
    assert.equal((await r.call("GET", "/api/ai/local/guess/settings")).body.today, 3);
    clock = Date.parse("2026-12-15T00:00:01Z");
    assert.equal((await r.guess()).status, 200);
    assert.equal(requests.length, 4);
  });
});

describe("the guess settings", () => {
  it("default to off with no models, and refuse a sixth or malformed model", async () => {
    const r = await rig({ on: false });
    assert.deepEqual((await r.call("GET", "/api/ai/local/guess/settings")).body, { on: false, models: [], using: ["m-1"], host: `127.0.0.1:${port}`, today: 0, perDay: GUESS_LIMITS.perDay });
    for (const body of [{ on: true, models: ["a", "b", "c", "d", "e", "f"] }, { on: true, models: ["bad model"] }, { on: "yes", models: [] }, { on: true }, { on: true, models: [], extra: 1 }, { on: true, models: ["a", "a"] }]) {
      assert.deepEqual(await r.call("PUT", "/api/ai/local/guess/settings", body), { status: 400, body: { error: "invalid_guess_settings" } }, JSON.stringify(body));
    }
  });

  it("survive a key change on the same origin and reset on a new one", async () => {
    const r = await rig({ models: ["small-1"] });
    await r.call("PUT", "/api/ai/local/provider", { wire: "openai", baseUrl: `http://127.0.0.1:${port}/v1`, model: "m-2" });
    assert.deepEqual((await r.call("GET", "/api/ai/local/guess/settings")).body.models, ["small-1"]);
    await r.call("PUT", "/api/ai/local/provider", { wire: "openai", baseUrl: `http://localhost:${port}/v1`, model: "m-2" });
    assert.deepEqual([(await r.call("GET", "/api/ai/local/guess/settings")).body.on, (await r.call("GET", "/api/ai/local/guess/settings")).body.models], [false, []]);
  });

  it("refuse a save with no provider", async () => {
    const none = createLocalApi({ session: { verify: () => true }, registry: { stores: () => [], list: () => [] }, ai: { provider: createAiProvider({ file: path.join(os.tmpdir(), `none-g-${process.pid}.json`), files: sealedFiles(undefined) }) } });
    const res = await none(new Request("app://osionos/api/ai/local/guess/settings", { method: "PUT", body: JSON.stringify({ on: true, models: [] }) }));
    assert.deepEqual([res.status, await res.json()], [409, { error: "no_provider" }]);
  });

  it("use OpenRouter's three fastest free models that answer with reasoning off when the owner names none", async () => {
    assert.deepEqual([...OPENROUTER_FREE], ["nvidia/nemotron-3.5-lightning:free", "nvidia/nemotron-3-nano-omni-30b-a3b-reasoning:free", "nvidia/nemotron-3.5-super-vl:free"]);
  });
});

describe("the day counter", () => {
  it("persists today's count in its file and starts over on the next UTC day", () => {
    const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "asap-guess-day-")), "ai-guess-day.json");
    let clock = Date.parse("2026-12-14T23:59:00Z");
    const one = createDayCounter({ file, now: () => clock });
    one.bump();
    one.bump();
    assert.equal(createDayCounter({ file, now: () => clock }).today(), 2);
    clock += 120_000;
    assert.equal(createDayCounter({ file, now: () => clock }).today(), 0);
    fs.writeFileSync(file, "{not json");
    assert.equal(createDayCounter({ file, now: () => clock }).today(), 0);
  });
});
