"use strict";
// The files edition's AI provider (groot ADR 0094): the URL rule (L5), the stored provider and
// its routes. The key goes in once and never comes back out (L1); it is bound to the origin the
// owner confirmed (L3, L4).
const { describe, it, before, beforeEach } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const { sealedFiles } = require("../desktop-seal");
const { assertOwnerOnly } = require("./owner-only");

const NATIVE = path.join(__dirname, "..", "native");
const load = (name) => import(pathToFileURL(path.join(NATIVE, name)).href);
// Repetitive on purpose: the secrets scan reads a random-looking test key as a real one.
const KEY = "sk-test-test-test";
const keychain = {
  isEncryptionAvailable: () => true,
  getSelectedStorageBackend: () => "gnome_libsecret",
  encryptString: (t) => Buffer.from(`enc(${t})`).reverse(),
  decryptString: (b) => Buffer.from(b).reverse().toString().replace(/^enc\((.*)\)$/s, "$1"),
};
let providerUrl, createAiProvider, createLocalApi;

before(async () => {
  ({ providerUrl, createAiProvider } = await load("aiProvider.mjs"));
  ({ createLocalApi } = await load("localApi.mjs"));
});

describe("providerUrl (L5)", () => {
  it("keeps https anywhere and http only on this computer, trailing slashes stripped", () => {
    const ok = {
      "https://api.openai.com/v1/": ["https://api.openai.com/v1", "api.openai.com", false],
      "https://api.anthropic.com": ["https://api.anthropic.com", "api.anthropic.com", false],
      "https://openrouter.ai:8443/api/v1//": ["https://openrouter.ai:8443/api/v1", "openrouter.ai:8443", false],
      "http://localhost:11434/v1": ["http://localhost:11434/v1", "localhost:11434", true],
      "http://127.0.0.1:1234": ["http://127.0.0.1:1234", "127.0.0.1:1234", true],
      "http://[::1]:8080/": ["http://[::1]:8080", "[::1]:8080", true],
      "https://localhost/v1": ["https://localhost/v1", "localhost", true],
      "https://bücher.example/v1": ["https://xn--bcher-kva.example/v1", "xn--bcher-kva.example", false],
    };
    for (const [input, [baseUrl, host, loopback]] of Object.entries(ok)) {
      const got = providerUrl(input);
      assert.deepEqual(got && [got.baseUrl, got.host, got.loopback], [baseUrl, host, loopback], input);
    }
  });

  it("refuses every other scheme, host, credential, query and fragment", () => {
    for (const input of [
      "http://example.com/v1", "http://localhost.evil.com", "http://127.0.0.2:11434", "http://0.0.0.0:11434",
      "ftp://example.com", "javascript:alert(1)", "file:///etc/passwd", "data:text/plain,x",
      "https://user:pass@example.com", "https://user@example.com", "https://@example.com",
      "https://example.com/v1?key=1", "https://example.com/v1?", "https://example.com/v1#x",
      "https://evil.com\\@good.com", " https://example.com", "https://exa mple.com", "https://example.com/v1\n",
      "", "https://", `https://example.com/${"a".repeat(2100)}`, 42, null, undefined, {},
    ]) {
      assert.equal(providerUrl(input), null, String(input));
    }
  });
});

function rig({ safeStorage = keychain, answer = true } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "asap-ai-"));
  const file = path.join(dir, "files-edition", "ai-provider.json");
  const asked = [];
  let confirm = async (question) => { asked.push(question); return typeof answer === "function" ? answer(question) : answer; };
  const provider = createAiProvider({ file, files: sealedFiles(safeStorage), confirm: (q) => confirm(q) });
  const api = createLocalApi({ session: { verify: (h) => h === "Bearer t" }, registry: { stores: () => [], list: () => [] }, ai: { provider } });
  const seen = [];
  const call = async (method, p, body) => {
    const res = await api(new Request(`app://osionos${p}`, { method, headers: { authorization: "Bearer t", "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) }));
    const text = await res.text();
    seen.push(text);
    return { status: res.status, body: text ? JSON.parse(text) : null };
  };
  return { file, asked, provider, call, seen, setConfirm: (fn) => { confirm = fn; } };
}

const openai = (extra = {}) => ({ wire: "openai", baseUrl: "https://api.openai.com/v1/", model: "gpt-4o-mini", apiKey: KEY, ...extra });
const NONE = { configured: false, locked: false, wire: null, baseUrl: null, model: null, sealed: true };

// KA6: the owner can click Deny on the macOS prompt mid-session; the sealed file stays on disk.
function lockedRig() {
  let refuse = false;
  const safeStorage = { ...keychain, decryptString: (b) => { if (refuse) throw new Error("denied 10.9.8.7"); return keychain.decryptString(b); } };
  const r = rig({ safeStorage });
  return { ...r, dir: path.dirname(path.dirname(r.file)), setRefuse: (v) => { refuse = v; } };
}

describe("/api/ai/local/provider", () => {
  let r;
  beforeEach(() => { r = rig(); });

  it("names the invalid field", async () => {
    for (const [body, field] of [
      [openai({ wire: "gemini" }), "wire"], [openai({ wire: undefined }), "wire"],
      [openai({ baseUrl: "http://example.com" }), "baseUrl"], [openai({ baseUrl: undefined }), "baseUrl"],
      [openai({ model: "gpt 4" }), "model"], [openai({ model: "m".repeat(129) }), "model"], [openai({ model: 4 }), "model"],
      [openai({ apiKey: "sk\nx" }), "apiKey"], [openai({ apiKey: "k".repeat(4097) }), "apiKey"], [openai({ apiKey: 7 }), "apiKey"],
    ]) {
      assert.deepEqual(await r.call("PUT", "/api/ai/local/provider", body), { status: 400, body: { error: "invalid_provider", field } }, JSON.stringify(body).slice(0, 80));
    }
    assert.deepEqual((await r.call("GET", "/api/ai/local/provider")).body, NONE);
    assert.deepEqual(r.asked, []);
  });

  it("asks before the first save, stores the key sealed 0600, and never answers with it", async () => {
    assert.deepEqual(await r.call("GET", "/api/ai/local/provider"), { status: 200, body: NONE });
    assert.deepEqual(await r.call("PUT", "/api/ai/local/provider", openai({ apiKey: undefined })), { status: 400, body: { error: "key_required" } });
    const saved = await r.call("PUT", "/api/ai/local/provider", openai());
    const status = { configured: true, locked: false, wire: "openai", baseUrl: "https://api.openai.com/v1", model: "gpt-4o-mini", sealed: true };
    assert.deepEqual(saved, { status: 200, body: status });
    assert.deepEqual(r.asked, [{ host: "api.openai.com", loopback: false }]);
    assert.deepEqual((await r.call("GET", "/api/ai/local/provider")).body, status);
    assertOwnerOnly(r.file);
    assert.ok(!fs.readFileSync(r.file, "utf8").includes(KEY), "the key is sealed on disk");
    assert.equal(r.provider.credentials().apiKey, KEY);
    assert.ok(r.seen.every((t) => !t.includes(KEY)), "a response carried the key");
  });

  it("keeps the key without a dialog when only the model changes on the same origin", async () => {
    await r.call("PUT", "/api/ai/local/provider", openai());
    const next = await r.call("PUT", "/api/ai/local/provider", openai({ apiKey: undefined, model: "gpt-4.1", baseUrl: "https://api.openai.com/v2" }));
    assert.equal(next.status, 200);
    assert.equal(next.body.model, "gpt-4.1");
    assert.equal(r.asked.length, 1);
    assert.equal(r.provider.credentials().apiKey, KEY);
  });

  it("refuses to carry the key to another origin, and asks again with a new one", async () => {
    await r.call("PUT", "/api/ai/local/provider", openai());
    for (const baseUrl of ["https://evil.example/v1", "https://api.openai.com:444/v1", "https://api.openai.com.evil.example/v1"]) {
      assert.deepEqual(await r.call("PUT", "/api/ai/local/provider", openai({ apiKey: undefined, baseUrl })), { status: 400, body: { error: "key_required" } }, baseUrl);
    }
    assert.equal(r.provider.credentials().baseUrl, "https://api.openai.com/v1");
    const moved = await r.call("PUT", "/api/ai/local/provider", { wire: "anthropic", baseUrl: "https://api.anthropic.com", model: "claude-sonnet-4-5", apiKey: "sk-ant-other" });
    assert.equal(moved.status, 200);
    assert.deepEqual(r.asked.at(-1), { host: "api.anthropic.com", loopback: false });
    assert.equal(r.provider.credentials().apiKey, "sk-ant-other");
    // This computer takes no key, and the stored one does not follow the provider there.
    assert.equal((await r.call("PUT", "/api/ai/local/provider", openai({ apiKey: undefined, baseUrl: "http://localhost:443/v1" }))).status, 200);
    assert.deepEqual(r.asked.at(-1), { host: "localhost:443", loopback: true });
    assert.equal(r.provider.credentials().apiKey, null);
  });

  it("stores nothing when the owner says no", async () => {
    r.setConfirm(async () => false);
    assert.deepEqual(await r.call("PUT", "/api/ai/local/provider", openai()), { status: 403, body: { error: "declined" } });
    assert.equal(fs.existsSync(r.file), false);
    assert.equal(r.provider.credentials(), null);
  });

  it("holds one dialog at a time", async () => {
    let yes;
    r.setConfirm(() => new Promise((resolve) => { yes = resolve; }));
    const first = r.call("PUT", "/api/ai/local/provider", openai());
    await new Promise((resolve) => setImmediate(resolve));
    assert.deepEqual(await r.call("PUT", "/api/ai/local/provider", openai({ baseUrl: "https://other.example" })), { status: 409, body: { error: "confirm_pending" } });
    yes(true);
    assert.equal((await first).status, 200);
    r.setConfirm(async () => true);
    assert.equal((await r.call("PUT", "/api/ai/local/provider", openai({ baseUrl: "https://other.example" }))).status, 200);
  });

  it("takes no key on this computer, and says the prompts stay here", async () => {
    const saved = await r.call("PUT", "/api/ai/local/provider", { wire: "openai", baseUrl: "http://127.0.0.1:11434/v1", model: "llama3.2:3b" });
    assert.equal(saved.status, 200);
    assert.deepEqual(r.asked, [{ host: "127.0.0.1:11434", loopback: true }]);
    assert.equal(r.provider.credentials().apiKey, null);
  });

  it("forgets the provider", async () => {
    await r.call("PUT", "/api/ai/local/provider", openai());
    assert.deepEqual(await r.call("DELETE", "/api/ai/local/provider"), { status: 204, body: null });
    assert.deepEqual((await r.call("GET", "/api/ai/local/provider")).body, NONE);
    assert.equal(fs.existsSync(r.file), false);
    assert.equal((await r.call("DELETE", "/api/ai/local/provider")).status, 204);
  });

  it("reports a provider the keychain refuses as locked, not as absent", async (t) => {
    const r = lockedRig();
    t.after(() => fs.rmSync(r.dir, { recursive: true, force: true }));
    await r.call("PUT", "/api/ai/local/provider", openai());
    r.setRefuse(true);
    assert.deepEqual(await r.call("GET", "/api/ai/local/provider"), { status: 200, body: { configured: false, locked: true, wire: null, baseUrl: null, model: null, sealed: true } });
    assert.ok(r.seen.every((s) => !s.includes(KEY) && !s.includes("10.9.8.7")), "a response carried the key or the decrypt error");
  });

  it("keeps the sealed key when a save arrives while the keychain refuses", async (t) => {
    const r = lockedRig();
    t.after(() => fs.rmSync(r.dir, { recursive: true, force: true }));
    await r.call("PUT", "/api/ai/local/provider", openai());
    const before = fs.readFileSync(r.file);
    const asked = r.asked.length;
    r.setRefuse(true);
    const put = await r.call("PUT", "/api/ai/local/provider", { wire: "anthropic", baseUrl: "https://api.anthropic.com", model: "claude-sonnet-4-5", apiKey: "sk-ant-other" });
    assert.deepEqual(put, { status: 423, body: { error: "locked" } });
    assert.equal(r.asked.length, asked);
    assert.deepEqual(fs.readFileSync(r.file), before);
  });

  it("does not forget a provider it cannot open", async (t) => {
    const r = lockedRig();
    t.after(() => fs.rmSync(r.dir, { recursive: true, force: true }));
    await r.call("PUT", "/api/ai/local/provider", openai());
    const before = fs.readFileSync(r.file);
    r.setRefuse(true);
    assert.deepEqual(await r.call("DELETE", "/api/ai/local/provider"), { status: 423, body: { error: "locked" } });
    assert.deepEqual(fs.readFileSync(r.file), before);
    // A relaunch (fresh safeStorage object) still finds the sealed provider intact and can forget it.
    const relaunched = createAiProvider({ file: r.file, files: sealedFiles(keychain) });
    assert.equal(relaunched.status().configured, true);
    assert.equal(relaunched.status().locked, false);
    relaunched.clear();
    assert.equal(fs.existsSync(r.file), false);
  });

  it("says locked: false when nothing is saved and when a provider is saved", async (t) => {
    const r = lockedRig();
    t.after(() => fs.rmSync(r.dir, { recursive: true, force: true }));
    assert.equal((await r.call("GET", "/api/ai/local/provider")).body.locked, false);
    await r.call("PUT", "/api/ai/local/provider", openai());
    assert.equal((await r.call("GET", "/api/ai/local/provider")).body.locked, false);
  });

  it("reports an unsealed store before and after the save (L6)", async () => {
    const plain = rig({ safeStorage: { ...keychain, getSelectedStorageBackend: () => "basic_text" } });
    assert.equal((await plain.call("GET", "/api/ai/local/provider")).body.sealed, false);
    assert.equal((await plain.call("PUT", "/api/ai/local/provider", openai())).body.sealed, false);
    assertOwnerOnly(plain.file);
  });

  it("is signed-in only, and the capability says it is served", async () => {
    const api = createLocalApi({ session: { verify: () => false }, registry: { stores: () => [], list: () => [] }, ai: { provider: r.provider } });
    for (const [method, p] of [["GET", "/api/ai/local/provider"], ["PUT", "/api/ai/local/provider"], ["DELETE", "/api/ai/local/provider"], ["POST", "/api/ai/local/chat"]]) {
      assert.equal((await api(new Request(`app://osionos${p}`, { method }))).status, 401, `${method} ${p}`);
    }
    assert.equal((await r.call("GET", "/api/capabilities")).body.capabilities.aiLocal, true);
  });
});
