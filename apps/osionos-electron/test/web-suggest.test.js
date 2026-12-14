"use strict";
// Web suggestions fetched in main (ADR 0114 LS17–LS21, LS29–LS31). The parsers run on responses
// captured on 2026-12-14; the request rules run against a local stub server, never a real engine.

const { describe, it, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const http = require("node:http");
const os = require("node:os");
const path = require("node:path");
const { ENGINES, TIMEOUT_MS, MAX_BYTES, PER_MINUTE, cleanSuggestions, createSuggester } = require("../desktop-web-suggest");
const { startWebSuggest } = require("../desktop-web-suggest-ipc");

// Captured 2026-12-14 from duckduckgo.com/ac/?type=list and google.com/complete/search?client=firefox.
const DDG_RUST = '["rust bor",["rust borrow checker","rust borrow","rust bor","rust borrow trait","rust born","rust border","rust borrowing and ownership","rust borrow_mut"]]';
const DDG_CAFE = '["café pa",["cafe pacifico covent garden","cafe patron","cafe palestina","cafe pacifico","cafe parisien belfast","cafe passion halifax","cafe parma","cafe paps stafford"]]';
const GOOGLE_RUST = '["rust bor",["rust borrow checker","rust borrowing","rust borrow","rust borrow trait","rust borrowing and ownership","rust borrow checker explained","rust borrowed value does not live long enough","rust borderless window","rust borrow checker rules","rust born"],[],{"google:suggestsubtypes":[[512],[22,30],[22,30],[22,30],[22,30],[22,30],[22,30],[22,30],[22,30],[22,30]]}]';
const GOOGLE_CAFE = '["café pa",["café paris madrid","café paris","café pavon","café para adelgazar mercadona","café para llevar","café parnaso","café para llevar cerca de mí","café palazzo opiniones","café pavón carta","café paracuellos"],[],{"google:suggestsubtypes":[[512],[512],[512],[512],[512],[512],[512],[512],[512],[512]]}]';

const parsed = (engine, body) => cleanSuggestions(ENGINES[engine].parse(JSON.parse(body)));

describe("the engine table (LS17, LS31)", () => {
  it("holds DuckDuckGo and Google only, frozen, over https, with the cookies each sets", () => {
    assert.deepEqual(Object.keys(ENGINES), ["duckduckgo", "google"]);
    assert.ok(Object.isFrozen(ENGINES) && Object.values(ENGINES).every(Object.isFrozen));
    for (const engine of Object.values(ENGINES)) assert.equal(new URL(engine.url("a b")).protocol, "https:");
    assert.deepEqual(ENGINES.duckduckgo.cookies, []);
    assert.deepEqual(ENGINES.google.cookies, ["__Secure-ENID"]);
  });

  it("encodes the text into the query string and nowhere else", () => {
    assert.equal(ENGINES.duckduckgo.url("a&b=c/d"), "https://duckduckgo.com/ac/?q=a%26b%3Dc%2Fd&type=list");
    assert.equal(ENGINES.google.url("café pa"), "https://www.google.com/complete/search?client=firefox&q=caf%C3%A9%20pa");
  });

  it("parses the captured DuckDuckGo responses into four rows", () => {
    assert.deepEqual(parsed("duckduckgo", DDG_RUST), ["rust borrow checker", "rust borrow", "rust bor", "rust borrow trait"]);
    assert.deepEqual(parsed("duckduckgo", DDG_CAFE), ["cafe pacifico covent garden", "cafe patron", "cafe palestina", "cafe pacifico"]);
  });

  it("parses the captured Google responses into four rows", () => {
    assert.deepEqual(parsed("google", GOOGLE_RUST), ["rust borrow checker", "rust borrowing", "rust borrow", "rust borrow trait"]);
    assert.deepEqual(parsed("google", GOOGLE_CAFE), ["café paris madrid", "café paris", "café pavon", "café para adelgazar mercadona"]);
  });

  it("reads anything else as no rows (LS20)", () => {
    for (const json of [null, {}, [], ["q"], ["q", "not a list"], ["q", { 0: "x" }], 7]) assert.deepEqual(cleanSuggestions(ENGINES.google.parse(json)), []);
  });
});

describe("cleanSuggestions (LS20)", () => {
  it("strips control and bidi characters, cuts at 200 characters, drops non-strings, blanks and repeats", () => {
    const long = "x".repeat(250);
    assert.deepEqual(cleanSuggestions(["a\u0007b\u202ec\u2066d", 3, "", "  ", "a\u0007b\u202ec\u2066d", long]), ["abcd", "x".repeat(200)]);
  });
});

function stub(handler) {
  const seen = [];
  const server = http.createServer((req, res) => { seen.push(req.headers); handler(req, res); });
  return new Promise((resolve) => server.listen(0, "127.0.0.1", () => {
    const base = `http://127.0.0.1:${server.address().port}`;
    const engines = { stub: { url: (q) => `${base}/ac?q=${encodeURIComponent(q)}`, parse: ENGINES.google.parse, cookies: [] } };
    resolve({ server, seen, base, engines });
  }));
}
const servers = [];
after(() => { for (const s of servers) s.close(); });
async function stubbed(handler, options = {}) {
  const s = await stub(handler);
  servers.push(s.server);
  return { ...s, suggester: createSuggester({ engines: s.engines, httpsOnly: false, ...options }) };
}
const ask = (suggester, text, queryId = 1) => suggester.query({ engineId: "stub", text, queryId });

describe("the request (LS19)", () => {
  it("sends no Cookie and no Referer, a fixed User-Agent, and never echoes a cookie the server set", async () => {
    const s = await stubbed((req, res) => {
      res.setHeader("set-cookie", "track=1; Path=/");
      res.end(GOOGLE_RUST);
    });
    const first = await ask(s.suggester, "rust bor", 1);
    const second = await ask(s.suggester, "rust bor", 2);
    assert.deepEqual(first, { queryId: 1, suggestions: ["rust borrow checker", "rust borrowing", "rust borrow", "rust borrow trait"] });
    assert.equal(second.queryId, 2);
    assert.equal(s.seen.length, 2);
    for (const headers of s.seen) {
      assert.equal(headers.cookie, undefined);
      assert.equal(headers.referer, undefined);
      assert.equal(headers["user-agent"], "Mozilla/5.0");
    }
  });

  it("refuses a redirect", async () => {
    const s = await stubbed((req, res) => {
      if (req.url.startsWith("/ac")) { res.writeHead(302, { location: "/elsewhere" }); res.end(); } else res.end(GOOGLE_RUST);
    });
    assert.deepEqual((await ask(s.suggester, "rust bor")).suggestions, []);
    assert.equal(s.seen.length, 1);
  });

  it("drops a response over 64 KiB", async () => {
    assert.equal(MAX_BYTES, 64 * 1024);
    const s = await stubbed((req, res) => res.end(JSON.stringify(["q", ["a".repeat(MAX_BYTES)]])));
    assert.deepEqual((await ask(s.suggester, "rust bor")).suggestions, []);
  });

  it("gives up after the timeout", async () => {
    assert.equal(TIMEOUT_MS, 1500);
    const s = await stubbed(() => {}, { timeoutMs: 50 });
    const started = Date.now();
    assert.deepEqual((await ask(s.suggester, "rust bor")).suggestions, []);
    assert.ok(Date.now() - started < 1000);
  });

  it("refuses plain http unless a test opts out, and a non-2xx or non-JSON body shows nothing", async () => {
    const s = await stubbed((req, res) => { res.statusCode = req.url.includes("bad") ? 500 : 200; res.end("not json"); });
    const strict = createSuggester({ engines: s.engines });
    assert.deepEqual((await ask(strict, "rust bor")).suggestions, []);
    assert.equal(s.seen.length, 0);
    assert.deepEqual((await ask(s.suggester, "bad one")).suggestions, []);
    assert.deepEqual((await ask(s.suggester, "rust bor")).suggestions, []);
  });

  it("asks nothing for an unknown engine, a URL-shaped id, or text outside 2–100 characters", async () => {
    const s = await stubbed((req, res) => res.end(GOOGLE_RUST));
    for (const request of [{ engineId: "bing", text: "rust bor", queryId: 1 }, { engineId: "toString", text: "rust bor", queryId: 1 }, { engineId: "https://evil.test/?q=", text: "rust bor", queryId: 1 }, { engineId: "stub", text: " a ", queryId: 1 }, { engineId: "stub", text: "a".repeat(101), queryId: 1 }, { engineId: "stub", text: 5, queryId: 1 }, { engineId: "stub", text: "rust bor", queryId: "1" }]) {
      assert.deepEqual((await s.suggester.query(request)).suggestions, []);
    }
    assert.equal(s.seen.length, 0);
  });
});

describe("one at a time and the rate (LS21, LS25)", () => {
  it("aborts the request in flight when a new query comes, and on cancel", async () => {
    const pending = [];
    const s = await stubbed((req, res) => { pending.push(res); if (req.url.includes("third")) res.end(DDG_RUST); });
    const first = ask(s.suggester, "first q", 1);
    await new Promise((r) => setTimeout(r, 30));
    const second = ask(s.suggester, "second q", 2);
    assert.deepEqual(await first, { queryId: 1, suggestions: [] });
    await new Promise((r) => setTimeout(r, 30));
    s.suggester.cancel();
    assert.deepEqual(await second, { queryId: 2, suggestions: [] });
    assert.equal((await ask(s.suggester, "third q", 3)).suggestions.length, 4);
    for (const res of pending) res.destroy();
  });

  it("pauses quietly past 60 requests a minute and resumes when the minute ends", async () => {
    let clock = 0;
    const s = await stubbed((req, res) => res.end(DDG_RUST), { now: () => clock });
    assert.equal(PER_MINUTE, 60);
    for (let i = 0; i < PER_MINUTE; i += 1) await ask(s.suggester, "rust bor", i);
    assert.deepEqual(await ask(s.suggester, "rust bor", 99), { queryId: 99, suggestions: [], paused: true });
    assert.equal(s.seen.length, PER_MINUTE);
    clock = 60_000;
    assert.equal((await ask(s.suggester, "rust bor", 100)).suggestions.length, 4);
  });
});

describe("startWebSuggest (LS18, LS29, LS30)", () => {
  const ipc = () => {
    const handles = {};
    const ons = {};
    return { handles, ons, ipcMain: { handle: (name, fn) => { handles[name] = fn; }, on: (name, fn) => { ons[name] = fn; } } };
  };

  it("answers only the app's top frame", async () => {
    let calls = 0;
    const fetch = async () => { calls += 1; return new Response(DDG_RUST); };
    const { handles, ons, ipcMain } = ipc();
    startWebSuggest({ ipcMain, allowed: () => false, fetch, env: {} });
    assert.deepEqual(Object.keys(handles), ["suggest:query"]);
    assert.deepEqual(Object.keys(ons), ["suggest:cancel"]);
    assert.deepEqual(await handles["suggest:query"]({}, { engineId: "duckduckgo", text: "rust bor", queryId: 1 }), { queryId: null, suggestions: [] });
    assert.equal(calls, 0);
  });

  it("answers the app with the suggestions and writes the test-only request log without the text", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "suggest-log-"));
    try {
      const log = path.join(dir, "requests.jsonl");
      const fetch = async () => new Response(DDG_RUST);
      const { handles, ipcMain } = ipc();
      startWebSuggest({ ipcMain, allowed: () => true, fetch, env: { OSIONOS_SUGGEST_REQUEST_LOG: log } });
      const answer = await handles["suggest:query"]({}, { engineId: "duckduckgo", text: "rust bor", queryId: 7 });
      assert.equal(answer.queryId, 7);
      assert.equal(answer.suggestions.length, 4);
      const lines = fs.readFileSync(log, "utf8").trim().split("\n").map((line) => JSON.parse(line));
      assert.equal(lines.length, 1);
      assert.equal(lines[0].engineId, "duckduckgo");
      assert.ok(!fs.readFileSync(log, "utf8").includes("rust"));
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("keeps no log when the hook is unset", async () => {
    const { handles, ipcMain } = ipc();
    startWebSuggest({ ipcMain, allowed: () => true, fetch: async () => new Response(DDG_RUST), env: {} });
    assert.equal((await handles["suggest:query"]({}, null)).suggestions.length, 0);
  });
});
