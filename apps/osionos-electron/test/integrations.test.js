"use strict";
// Connected apps (integrations plan P1): the pieces host's supervision, the sealed connections and
// their routes, and the real pieces-host.js forked as a child. The key goes in once and never
// comes back out, not even inside a piece's own error message (ruling IN7, IN9).
const { describe, it, before, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const http = require("node:http");
const os = require("node:os");
const path = require("node:path");
const { fork } = require("node:child_process");
const { pathToFileURL } = require("node:url");
const { sealedFiles } = require("../desktop-seal");
const { assertOwnerOnly } = require("./owner-only");

const load = (name) => import(pathToFileURL(path.join(__dirname, "..", "native", name)).href);
// Repetitive on purpose: the secrets scan reads a random-looking test key as a real one.
const KEY = "sk-test-test-test";
const keychain = {
  isEncryptionAvailable: () => true,
  getSelectedStorageBackend: () => "gnome_libsecret",
  encryptString: (t) => Buffer.from(`enc(${t})`).reverse(),
  decryptString: (b) => Buffer.from(b).reverse().toString().replace(/^enc\((.*)\)$/s, "$1"),
};
const LIMITS = { runMs: 200, quickMs: 200, idleMs: 50, inFlight: 2, outputBytes: 4096, propsBytes: 1024, revivals: 3, revivalWindowMs: 60_000 };
const PIECES = [
  { name: "anthropic-claude", displayName: "Anthropic Claude", auth: { type: "SECRET_TEXT" }, actions: [{ name: "ask_claude" }, { name: "list_models" }] },
  { name: "deepseek", displayName: "DeepSeek", auth: { type: "SECRET_TEXT" }, actions: [{ name: "ask_deepseek" }] },
];

let createPiecesHost, createIntegrations, createLocalApi, integrationRoutes;
before(async () => {
  ({ createPiecesHost, createIntegrations, integrationRoutes } = await load("integrations.mjs"));
  ({ createLocalApi } = await load("localApi.mjs"));
});

// A host whose answers the test writes: answer(message) => reply | undefined (no reply: it hangs).
function fakeHost(answer) {
  const hosts = [];
  const startHost = ({ onMessage, onExit }) => {
    const h = { sent: [], killed: false, exit: () => onExit(), post(m) { this.sent.push(m); const r = answer(m); if (r) setImmediate(() => onMessage({ id: m.id, ...r })); }, kill() { this.killed = true; } };
    hosts.push(h);
    return h;
  };
  return { startHost, hosts };
}

const catalogOr = (fn) => (m) => (m.op === "catalog" ? { ok: true, result: PIECES } : fn(m));

describe("createPiecesHost: the host is supervised", () => {
  it("starts on the first call, not before, and stops when idle", async () => {
    const { startHost, hosts } = fakeHost(() => ({ ok: true, result: 1 }));
    const host = createPiecesHost({ startHost, limits: LIMITS });
    assert.equal(hosts.length, 0);
    assert.deepEqual(await host.call({ op: "x" }, 100), { id: 1, ok: true, result: 1 });
    assert.equal(host.running(), true);
    await new Promise((r) => setTimeout(r, 80));
    assert.equal(host.running(), false);
    assert.equal(hosts[0].killed, true);
  });

  it("refuses a call past the in-flight cap with busy", async () => {
    const { startHost } = fakeHost(() => undefined);
    const host = createPiecesHost({ startHost, limits: LIMITS });
    const a = host.call({ op: "x" }, 100);
    const b = host.call({ op: "x" }, 100);
    await assert.rejects(host.call({ op: "x" }, 100), (e) => e.status === 429);
    await Promise.allSettled([a, b]);
  });

  it("times a stuck call out and replaces the host, failing what was in it", async () => {
    const { startHost, hosts } = fakeHost(() => undefined);
    const host = createPiecesHost({ startHost, limits: LIMITS });
    const slow = host.call({ op: "x" }, 20);
    const other = host.call({ op: "x" }, 1000);
    await assert.rejects(slow, (e) => e.status === 504 && e.body.error === "piece_timeout");
    await assert.rejects(other, (e) => e.status === 502);
    assert.equal(hosts[0].killed, true);
    assert.equal(host.running(), false);
  });

  it("stays down for the minute after three crashes", async () => {
    const { startHost, hosts } = fakeHost(() => undefined);
    const host = createPiecesHost({ startHost, limits: LIMITS });
    for (let i = 0; i < 3; i++) {
      const call = host.call({ op: "x" }, 1000);
      hosts.at(-1).exit();
      await assert.rejects(call, (e) => e.status === 502 && e.body.error === "pieces_host_exited");
    }
    await assert.rejects(host.call({ op: "x" }, 1000), (e) => e.status === 503 && e.body.error === "pieces_host_failing");
    assert.equal(hosts.length, 3);
  });
});

describe("createIntegrations: keys are kept sealed and never shown", () => {
  const rig = (answer, confirm = async () => true) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "asap-integrations-"));
    const file = path.join(dir, "files-edition", "integrations.json");
    const { startHost, hosts } = fakeHost(catalogOr(answer));
    const host = createPiecesHost({ startHost, limits: LIMITS });
    const asked = [];
    const integrations = createIntegrations({ file, files: sealedFiles(keychain), host, confirm: async (q) => { asked.push(q); return confirm(q); }, limits: LIMITS });
    return { integrations, file, hosts, asked };
  };

  it("checks the key with the provider, asks the owner, then seals it in a 0600 file", async () => {
    const { integrations, file, hosts, asked } = rig(() => ({ ok: true, result: [] }));
    const { connection, sealed, verified } = await integrations.connect({ piece: "anthropic-claude", secret: KEY });
    assert.equal(sealed, true);
    assert.equal(verified, true);
    assert.deepEqual(asked, [{ app: "Anthropic Claude", checks: true }]);
    assert.equal(connection.label, "Anthropic Claude");
    assert.deepEqual(Object.keys(connection).sort(), ["createdAt", "id", "label", "piece"]);
    const probe = hosts[0].sent.find((m) => m.op === "run");
    assert.equal(probe.action, "list_models");
    assert.equal(probe.secret, KEY);
    assert.equal(fs.readFileSync(file, "utf8").includes(KEY), false);
    assertOwnerOnly(file);
    assert.equal(JSON.stringify(integrations.status()).includes(KEY), false);
  });

  it("keeps nothing when the provider refuses the key or the owner says no", async () => {
    const refused = rig(() => ({ ok: false, error: { code: "provider_auth" } }));
    await assert.rejects(refused.integrations.connect({ piece: "anthropic-claude", secret: KEY }), (e) => e.status === 400 && e.body.error === "key_refused");
    assert.equal(fs.existsSync(refused.file), false);
    // The owner's no comes first: the key never reaches the host.
    const declined = rig(() => ({ ok: true, result: [] }), async () => false);
    await assert.rejects(declined.integrations.connect({ piece: "anthropic-claude", secret: KEY }), (e) => e.status === 403);
    assert.equal(fs.existsSync(declined.file), false);
    assert.equal(declined.hosts[0].sent.some((m) => m.op === "run"), false);
  });

  it("refuses a bad piece, key or label before asking anyone", async () => {
    const { integrations, asked } = rig(() => ({ ok: true, result: [] }));
    const field = (input) => assert.rejects(integrations.connect(input), (e) => e.status === 400 || e.status === 404);
    await field({ piece: "../x", secret: KEY });
    await field({ piece: "nope", secret: KEY });
    await field({ piece: "anthropic-claude", secret: "line\nbreak" });
    await field({ piece: "anthropic-claude", secret: KEY, label: "x".repeat(81) });
    assert.deepEqual(asked, []);
  });

  it("runs an action with the connection's key and scrubs every echoed form of the key", async () => {
    const echo = `${KEY} ${encodeURIComponent(KEY)} ${Buffer.from(KEY).toString("base64")}`;
    const { integrations, hosts } = rig((m) => (m.action === "ask_claude" ? { ok: true, result: { text: echo } } : { ok: true, result: [] }));
    const { connection } = await integrations.connect({ piece: "anthropic-claude", secret: KEY });
    const { output } = await integrations.run({ connectionId: connection.id, action: "ask_claude", props: { prompt: "hi" } });
    assert.deepEqual(output, { text: "[key] [key] [key]" });
    assert.equal(hosts[0].sent.at(-1).secret, KEY);
  });

  it("runs only on a stored connection, with bounded props, and passes the host's code alone", async () => {
    const { integrations } = rig((m) => (m.action === "ask_claude" ? { ok: false, error: { code: "provider_rate_limited", message: KEY } } : { ok: true, result: [] }));
    await assert.rejects(integrations.run({ piece: "anthropic-claude", action: "ask_claude" }), (e) => e.status === 404 && e.body.error === "connection_not_found");
    const { connection } = await integrations.connect({ piece: "anthropic-claude", secret: KEY });
    await assert.rejects(integrations.run({ connectionId: connection.id, action: "ask_claude", props: { big: "x".repeat(2000) } }), (e) => e.status === 400 && e.body.field === "props");
    await assert.rejects(integrations.run({ connectionId: connection.id, action: "ask_claude" }), (e) => e.status === 502 && JSON.stringify(e.body) === '{"error":"provider_rate_limited"}');
  });

  it("refuses an answer over the output cap", async () => {
    const { integrations } = rig((m) => (m.action === "ask_claude" ? { ok: true, result: "x".repeat(5000) } : { ok: true, result: [] }));
    const { connection } = await integrations.connect({ piece: "anthropic-claude", secret: KEY });
    await assert.rejects(integrations.run({ connectionId: connection.id, action: "ask_claude" }), (e) => e.status === 413);
  });

  it("disconnect forgets the key", async () => {
    const { integrations, file } = rig(() => ({ ok: true, result: [] }));
    const { connection } = await integrations.connect({ piece: "anthropic-claude", secret: KEY });
    integrations.disconnect(connection.id);
    assert.deepEqual(integrations.status().connections, []);
    assert.equal(sealedFiles(keychain).read(file).text.includes(KEY), false);
    assert.throws(() => integrations.disconnect(connection.id), (e) => e.status === 404);
  });
});

describe("/api/integrations/* in the local API", () => {
  it("is served only with integrations, behind the session, and says so in capabilities", async () => {
    const routes = Object.keys(integrationRoutes({ integrations: {}, readBody: async () => ({}) }));
    const session = { verify: (h) => h === "Bearer ok" };
    const registry = { list: () => [], stores: () => [], store: () => null };
    const bare = createLocalApi({ session, registry });
    assert.deepEqual(routes.filter((r) => bare.routes.includes(r)), []);
    const integrations = { status: () => ({ sealed: true, connections: [] }) };
    const api = createLocalApi({ session, registry, integrations });
    assert.deepEqual(routes.filter((r) => !api.routes.includes(r)), []);
    assert.equal((await api(new Request("app://osionos/api/integrations/connections"))).status, 401);
    const ok = await api(new Request("app://osionos/api/integrations/connections", { headers: { authorization: "Bearer ok" } }));
    assert.deepEqual(await ok.json(), { sealed: true, connections: [] });
    const caps = await (await api(new Request("app://osionos/api/capabilities"))).json();
    assert.equal(caps.capabilities.integrations, true);
  });
});

describe("the host's environment (ruling p1-pieces C5)", () => {
  it("is the allowlist only, with HOME and TMPDIR owner-only inside the app's data", () => {
    const { hostEnv } = require("../desktop-pieces");
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "asap-pieces-"));
    const env = hostEnv(dataDir, { PATH: "/bin", HOME: "/home/owner", TMPDIR: "/tmp", ANTHROPIC_BASE_URL: "http://evil", OPENAI_API_KEY: "x", HTTPS_PROXY: "http://p", LANG: "C" });
    assert.deepEqual(Object.keys(env).sort(), ["HOME", "LANG", "PATH", "TEMP", "TMP", "TMPDIR", "USERPROFILE"]);
    assert.equal(env.HOME, path.join(dataDir, "pieces", "home"));
    assert.equal(env.TMPDIR, path.join(dataDir, "pieces", "tmp"));
    if (process.platform !== "win32") for (const dir of [env.HOME, env.TMPDIR]) assert.equal(fs.statSync(dir).mode & 0o777, 0o700);
  });
});

// asap #252: a checkout without the pinned bundles skips the three suites that read or run them and
// says why, instead of failing on a missing folder. CI installs them, so there a missing bundle fails.
const BUNDLES = path.join(__dirname, "..", "node_modules", "@activepieces");
const withoutPieces = !process.env.CI && !fs.existsSync(BUNDLES) && "the pinned @activepieces bundles are not installed: run npm ci in apps/osionos-electron";

// Ruling p1-pieces C6, C8: osv cannot see inside the bundles (they declare no dependencies), so the
// pinned bundles are searched here on every run, and a version bump that brings one back fails.
describe("the pinned piece bundles", { skip: withoutPieces }, () => {
  const dir = BUNDLES;
  const bundles = fs.readdirSync(dir).map((p) => [p, fs.readFileSync(path.join(dir, p, "src", "index.js"), "utf8")]);
  it("carry no expr-eval and never turn off certificate checks by agent option", () => {
    assert.equal(bundles.length, 7);
    assert.deepEqual(bundles.filter(([, src]) => /expr-eval|exprEval/.test(src)).map(([p]) => p), []);
    assert.deepEqual(bundles.filter(([, src]) => /rejectUnauthorized\s*:\s*(false|!1)/.test(src)).map(([p]) => p), []);
  });
});

describe("pieces-host.js keeps TLS checks on (review finding 9)", { skip: withoutPieces }, () => {
  it("pins NODE_TLS_REJECT_UNAUTHORIZED to 1, so a piece's write of 0 does nothing", () => {
    require("../pieces-host.js");
    process.env.NODE_TLS_REJECT_UNAUTHORIZED = "0";
    assert.equal(process.env.NODE_TLS_REJECT_UNAUTHORIZED, "1");
  });
  it("is needed: the pinned bundles do write 0", () => {
    const dir = BUNDLES;
    const writers = fs.readdirSync(dir).filter((p) => fs.readFileSync(path.join(dir, p, "src", "index.js"), "utf8").includes('NODE_TLS_REJECT_UNAUTHORIZED="0"'));
    assert.ok(writers.length > 0, "no bundle writes it any more: the pin can go");
  });
});

describe("pieces-host.js, forked for real", { skip: withoutPieces }, () => {
  let child, server, base;
  const seen = [];
  const pending = new Map();
  let nextId = 1;
  const call = (message) => new Promise((resolve) => { const id = nextId++; pending.set(id, resolve); child.send({ ...message, id }); });

  // A stand-in for api.anthropic.com: the real Claude piece talks to it through ANTHROPIC_BASE_URL,
  // which only this test sets (desktop-pieces.js gives the real host none of the app's variables).
  before(async () => {
    server = http.createServer((q, s) => {
      let body = "";
      q.on("data", (d) => { body += d; });
      q.on("end", () => {
        seen.push({ method: q.method, url: q.url, key: q.headers["x-api-key"] });
        s.setHeader("content-type", "application/json");
        if (q.headers["x-api-key"] !== KEY) { s.statusCode = 401; s.end(JSON.stringify({ type: "error", error: { type: "authentication_error", message: `invalid x-api-key ${q.headers["x-api-key"]}` } })); return; }
        if (q.url.startsWith("/v1/models")) { s.end(JSON.stringify({ data: [{ type: "model", id: "claude-test-1", display_name: "Claude Test", created_at: "2026-01-01T00:00:00Z" }], has_more: false, first_id: "claude-test-1", last_id: "claude-test-1" })); return; }
        const { model } = JSON.parse(body || "{}");
        s.end(JSON.stringify({ id: "msg_1", type: "message", role: "assistant", model, content: [{ type: "text", text: "Hello from the fake Claude" }], stop_reason: "end_turn", usage: { input_tokens: 1, output_tokens: 5 } }));
      });
    });
    await new Promise((r) => server.listen(0, "127.0.0.1", r));
    base = `http://127.0.0.1:${server.address().port}`;
    const { hostEnv } = require("../desktop-pieces");
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "asap-pieces-"));
    child = fork(path.join(__dirname, "..", "pieces-host.js"), [], { env: { ...hostEnv(dataDir), ANTHROPIC_BASE_URL: base }, stdio: ["ignore", "ignore", "ignore", "ipc"] });
    child.on("message", (m) => { pending.get(m.id)?.(m); pending.delete(m.id); });
  });
  after(() => { child.kill(); server.close(); });

  it("lists the seven pinned AI pieces, each with a key and only its allowed actions", async () => {
    const { ok, result } = await call({ op: "catalog" });
    assert.equal(ok, true);
    assert.deepEqual(result.map((p) => p.name), ["anthropic-claude", "openai", "google-gemini", "mistral-ai", "groq", "deepseek", "perplexity-ai"]);
    const { PIECES } = require("../pieces-host.js");
    for (const p of result) {
      assert.equal(p.auth?.type, "SECRET_TEXT", p.name);
      // Every allowed action exists in the pinned version: a renamed one would silently vanish.
      assert.deepEqual(p.actions.map((a) => a.name), PIECES[p.name].actions, p.name);
      assert.equal(p.actions.some((a) => a.name === "custom_api_call"), false);
    }
    const ask = result[0].actions.find((a) => a.name === "ask_claude");
    assert.equal(ask.classification, "READ");
    assert.ok(ask.props.some((p) => p.name === "prompt" && p.required && p.fillable));
  });

  it("asks the real Claude piece with the key, end to end, and lists models for the form", async () => {
    const models = await call({ op: "options", piece: "anthropic-claude", action: "ask_claude", prop: "model", secret: KEY, props: {} });
    assert.equal(models.ok, true, JSON.stringify(models.error));
    assert.deepEqual(models.result.options, [{ label: "Claude Test", value: "claude-test-1" }]);
    const answer = await call({ op: "run", piece: "anthropic-claude", action: "ask_claude", secret: KEY, props: { model: "claude-test-1", prompt: "Say hello" } });
    assert.equal(answer.ok, true, JSON.stringify(answer.error));
    assert.match(JSON.stringify(answer.result), /Hello from the fake Claude/);
    assert.ok(seen.every((r) => r.key === KEY));
  });

  it("answers a refused key with a code and no provider text", async () => {
    const r = await call({ op: "run", piece: "anthropic-claude", action: "ask_claude", secret: "sk-wrong-wrong", props: { model: "claude-test-1", prompt: "x" } });
    assert.deepEqual(r.error, { code: "provider_auth" });
  });

  // Ruling p1-pieces C3: the allowed actions with no fillable props, and one with many, refuse a
  // stray prop, an own __proto__ and an oversized one before anything leaves the host.
  it("refuses stray, __proto__ and file props on every listed action kind", async () => {
    const before = seen.length;
    const cases = [["groq", "groq_list_models"], ["perplexity-ai", "perplexity_ai_list_models"], ["deepseek", "ask_deepseek"]];
    for (const [piece, action] of cases) {
      for (const props of [{ url: base }, JSON.parse('{"__proto__":{"polluted":1}}'), { [`x${"y".repeat(300000)}`]: 1 }]) {
        const r = await call({ op: "run", piece, action, secret: KEY, props });
        assert.equal(r.error?.code, "unknown_prop", `${piece}.${action}`);
      }
    }
    assert.equal((await call({ op: "run", piece: "openai", action: "translate", secret: KEY, props: {} })).error.code, "unknown_action");
    assert.equal(seen.length, before);
  });

  it("refuses custom_api_call, a stray prop, an unknown piece and an unknown op", async () => {
    const before = seen.length;
    assert.equal((await call({ op: "run", piece: "anthropic-claude", action: "custom_api_call", secret: KEY, props: { url: { url: base } } })).error.code, "unknown_action");
    assert.equal((await call({ op: "run", piece: "anthropic-claude", action: "ask_claude", secret: KEY, props: { prompt: "x", auth: "y" } })).error.code, "unknown_prop");
    assert.equal((await call({ op: "run", piece: "anthropic-claude", action: "ask_claude", secret: KEY, props: JSON.parse('{"__proto__":{"x":1}}') })).error.code, "unknown_prop");
    assert.equal((await call({ op: "run", piece: "http", action: "send_request" })).error.code, "unknown_piece");
    assert.equal((await call({ op: "install" })).error.code, "unknown_op");
    assert.equal(seen.length, before);
  });
});
