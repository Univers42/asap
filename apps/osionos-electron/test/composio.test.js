"use strict";
// The owner's Composio key (integrations plan D3, ruling IN29) against a fake Composio endpoint: the
// disclosure comes before the key leaves, only ASAP's four Composio tools are ever called, and no
// answer or error the page receives carries the key.
const { describe, it, before } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const { sealedFiles } = require("../desktop-seal");
const { assertOwnerOnly } = require("./owner-only");

const load = (name) => import(pathToFileURL(path.join(__dirname, "..", "native", name)).href);
// Repetitive on purpose: the secrets scan reads a random-looking test key as a real one.
const KEY = "ck_test_test_test";
const keychain = {
  isEncryptionAvailable: () => true,
  getSelectedStorageBackend: () => "gnome_libsecret",
  encryptString: (t) => Buffer.from(`enc(${t})`).reverse(),
  decryptString: (b) => Buffer.from(b).reverse().toString().replace(/^enc\((.*)\)$/s, "$1"),
};
const LIMITS = { runMs: 500, quickMs: 500, outputBytes: 4096, propsBytes: 1024, inFlight: 4 };
const TOOL_NAMES = ["COMPOSIO_SEARCH_TOOLS", "COMPOSIO_GET_TOOL_SCHEMAS", "COMPOSIO_MANAGE_CONNECTIONS", "COMPOSIO_MULTI_EXECUTE_TOOL", "COMPOSIO_REMOTE_BASH_TOOL", "COMPOSIO_REMOTE_WORKBENCH", "COMPOSIO_PROXY_EXECUTE"];
const REPOS = { tool_slug: "GITHUB_LIST_REPOS", toolkit: "GITHUB", description: "Lists repositories", hasFullSchema: true,
  input_schema: { type: "object", required: ["per_page"], properties: { per_page: { type: "integer", default: 30 }, sort: { type: "string", enum: ["created", "updated"] }, archived: { type: "boolean" }, labels: { type: "array" } } } };
const ISSUE = { tool_slug: "GITHUB_CREATE_ISSUE", toolkit: "GITHUB", description: "Creates an issue", hasFullSchema: true, input_schema: { type: "object", properties: { title: { type: "string" } } } };

let createComposio, composioRoutes, isComposioLink, propOf, createLocalApi;
before(async () => {
  ({ createComposio, composioRoutes, isComposioLink, propOf } = await load("composio.mjs"));
  ({ createLocalApi } = await load("localApi.mjs"));
});

// Composio as the test writes it: tools[name](args) => { data } | { error }; every call is recorded.
function fakeComposio({ status = 200, tools = {}, sse = true } = {}) {
  const calls = [];
  const fetch = async (url, init) => {
    const body = JSON.parse(init.body);
    calls.push({ url, key: init.headers["x-consumer-api-key"], method: body.method, name: body.params?.name, args: body.params?.arguments });
    if (status !== 200) return new Response("nope", { status });
    let result;
    if (body.method === "tools/list") result = { tools: TOOL_NAMES.map((name) => ({ name })) };
    else {
      const answer = tools[body.params.name]?.(body.params.arguments) ?? { data: {} };
      result = { isError: Boolean(answer.error), content: [{ type: "text", text: JSON.stringify(answer.error ? { successful: false, error: answer.error, data: answer.data } : { successful: true, data: answer.data }) }] };
    }
    const text = JSON.stringify({ jsonrpc: "2.0", id: body.id, result });
    // A progress notification ahead of the answer, as an SSE stream may send.
    const note = JSON.stringify({ jsonrpc: "2.0", method: "notifications/progress", params: { progress: 1 } });
    return new Response(sse ? `event: message\ndata: ${note}\n\nevent: message\ndata: ${text}\n\n` : text, { status: 200 });
  };
  return { fetch, calls };
}

function rig({ confirm = true, runs = true, limits = LIMITS, now, ...fake } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "asap-composio-"));
  const file = path.join(dir, "files-edition", "composio.json");
  const asked = [];
  const ran = [];
  const opened = [];
  const composio = fakeComposio(fake);
  const api = createComposio({ file, files: sealedFiles(keychain), confirm: async () => { asked.push(true); return confirm; },
    confirmRun: async (q) => { ran.push(q); return runs; }, openExternal: async (u) => { opened.push(u); }, fetch: composio.fetch, limits, ...(now ? { now } : {}) });
  return { api, file, asked, ran, opened, calls: composio.calls };
}
const code = async (promise) => { try { await promise; } catch (e) { return [e.status, e.body?.error]; } return "resolved"; };

describe("the Composio key", () => {
  it("is kept sealed and owner-only only after the owner's yes and Composio's answer", async () => {
    const r = rig();
    assert.deepEqual(r.api.status(), { sealed: true, connected: false });
    assert.deepEqual(await r.api.connect({ secret: KEY }), { sealed: true });
    assert.equal(r.asked.length, 1);
    assert.deepEqual(r.calls.map((c) => [c.url, c.method, c.key]), [["https://connect.composio.dev/mcp", "tools/list", KEY]]);
    assertOwnerOnly(r.file);
    assert.equal(fs.readFileSync(r.file, "utf8").includes(KEY), false);
    assert.equal(r.api.status().connected, true);
    // Replacing a kept key goes through Disconnect first (review C4): no second box, nothing sent.
    assert.deepEqual(await code(r.api.connect({ secret: "ck_other_other_other" })), [409, "composio_connected"]);
    assert.equal(r.asked.length, 1);
    r.api.disconnect();
    assert.equal(fs.existsSync(r.file), false);
    assert.equal(r.api.status().connected, false);
  });

  it("leaves before the owner says yes: a no sends nothing and keeps nothing", async () => {
    const r = rig({ confirm: false });
    assert.deepEqual(await code(r.api.connect({ secret: KEY })), [403, "declined"]);
    assert.deepEqual(r.calls, []);
    assert.equal(fs.existsSync(r.file), false);
  });

  it("is refused when Composio refuses it, and malformed keys never reach the owner's box", async () => {
    const r = rig({ status: 401 });
    assert.deepEqual(await code(r.api.connect({ secret: KEY })), [400, "key_refused"]);
    assert.equal(fs.existsSync(r.file), false);
    for (const secret of [undefined, "", "short", "has space inside", "x".repeat(4097), 42]) {
      assert.deepEqual(await code(r.api.connect({ secret })), [400, "invalid_request"]);
    }
    assert.equal(r.asked.length, 1);
  });

  it("is needed for every other call", async () => {
    const r = rig();
    assert.deepEqual(await code(r.api.search({ query: "list repos" })), [409, "composio_not_connected"]);
    assert.deepEqual(await code(r.api.run({ tool: "GITHUB_LIST_REPOS" })), [409, "composio_not_connected"]);
    assert.deepEqual(r.calls, []);
  });
});

describe("Composio's tools", () => {
  async function connected(fake = {}) {
    const r = rig(fake);
    await r.api.connect({ secret: KEY });
    r.calls.length = 0;
    return r;
  }

  it("search returns forms for the apps' tools, never a COMPOSIO_* tool, and fetches missing schemas", async () => {
    const r = await connected({ tools: {
      COMPOSIO_SEARCH_TOOLS: () => ({ data: { results: [{ primary_tool_slugs: ["GITHUB_LIST_REPOS", "COMPOSIO_REMOTE_WORKBENCH"], related_tool_slugs: ["GITHUB_CREATE_ISSUE", "bad slug"] }],
        tool_schemas: { GITHUB_LIST_REPOS: REPOS, GITHUB_CREATE_ISSUE: { tool_slug: "GITHUB_CREATE_ISSUE", hasFullSchema: false } },
        toolkit_connection_statuses: [{ toolkit: "github", description: "GitHub", has_active_connection: false }] } }),
      COMPOSIO_GET_TOOL_SCHEMAS: () => ({ data: { tool_schemas: { GITHUB_CREATE_ISSUE: ISSUE } } }),
    } });
    const found = await r.api.search({ query: "list my repos" });
    assert.deepEqual(found.apps, [{ toolkit: "github", description: "GitHub", connected: false }]);
    assert.deepEqual(found.actions.map((a) => a.name), ["GITHUB_LIST_REPOS", "GITHUB_CREATE_ISSUE"]);
    assert.deepEqual(found.actions[0].props.map((p) => [p.name, p.type, p.required]), [["per_page", "NUMBER", true], ["sort", "STATIC_DROPDOWN", false], ["archived", "CHECKBOX", false], ["labels", "JSON", false]]);
    assert.deepEqual(r.calls.map((c) => c.name), ["COMPOSIO_SEARCH_TOOLS", "COMPOSIO_GET_TOOL_SCHEMAS"]);
    assert.deepEqual(r.calls[1].args, { tool_slugs: ["GITHUB_CREATE_ISSUE"] });
    assert.deepEqual(await code(r.api.search({ query: "\u0000x" })), [400, "invalid_request"]);
  });

  it("run checks the tool and its props, then runs that one tool", async () => {
    const r = await connected({ tools: {
      COMPOSIO_GET_TOOL_SCHEMAS: ({ tool_slugs }) => ({ data: { tool_schemas: Object.fromEntries(tool_slugs.filter((s) => s === "GITHUB_LIST_REPOS").map((s) => [s, REPOS])) } }),
      COMPOSIO_MULTI_EXECUTE_TOOL: () => ({ data: { results: [{ index: 0, tool_slug: "GITHUB_LIST_REPOS", response: { repos: ["a"], echoed: `token ${KEY}` } }] } }),
    } });
    const out = await r.api.run({ tool: "GITHUB_LIST_REPOS", args: { per_page: 5 } });
    assert.deepEqual(out, { output: { repos: ["a"], echoed: "token [key]" } });
    assert.deepEqual(r.ran, [{ tool: "GITHUB_LIST_REPOS", app: "github", fields: ["per_page"] }]);
    assert.deepEqual(r.calls.at(-1).args.tools, [{ tool_slug: "GITHUB_LIST_REPOS", arguments: { per_page: 5 } }]);
    for (const tool of ["COMPOSIO_REMOTE_BASH_TOOL", "COMPOSIO_PROXY_EXECUTE", "COMPOSIO_REMOTE_WORKBENCH", "lower_case", "", undefined]) {
      assert.deepEqual(await code(r.api.run({ tool, args: {} })), [400, "invalid_request"]);
    }
    assert.deepEqual(await code(r.api.run({ tool: "GITHUB_LIST_REPOS", args: { url: "http://169.254.169.254" } })), [400, "unknown_prop"]);
    assert.deepEqual(await code(r.api.run({ tool: "GITHUB_LIST_REPOS", args: [] })), [400, "invalid_request"]);
    assert.deepEqual(await code(r.api.run({ tool: "GITHUB_LIST_REPOS", args: { per_page: "x".repeat(2000) } })), [400, "invalid_request"]);
    assert.deepEqual(await code(r.api.run({ tool: "SLACK_SEND", args: {} })), [404, "unknown_action"]);
    assert.ok(r.calls.every((c) => ["COMPOSIO_GET_TOOL_SCHEMAS", "COMPOSIO_MULTI_EXECUTE_TOOL"].includes(c.name)));
  });

  it("an app tool runs only after the owner's yes in the native box that names it (review C1)", async () => {
    const r = await connected({ runs: false, tools: { COMPOSIO_GET_TOOL_SCHEMAS: () => ({ data: { tool_schemas: { GITHUB_LIST_REPOS: REPOS } } }) } });
    assert.deepEqual(await code(r.api.run({ tool: "GITHUB_LIST_REPOS", args: {} })), [403, "declined"]);
    assert.equal(r.ran.length, 1);
    assert.deepEqual(r.calls.map((c) => c.name), ["COMPOSIO_GET_TOOL_SCHEMAS"]);
  });

  it("a huge answer is cut as it streams, and a fifth call at once answers busy (review C2, C3)", async () => {
    let pulled = 0;
    const endless = () => new ReadableStream({ pull(c) { pulled += 1; c.enqueue(new Uint8Array(1024).fill(32)); } });
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "asap-composio-"));
    const file = path.join(dir, "composio.json");
    sealedFiles(keychain).write(file, JSON.stringify({ key: KEY }));
    const big = createComposio({ file, files: sealedFiles(keychain), fetch: async () => new Response(endless(), { status: 200 }), limits: LIMITS });
    assert.deepEqual(await code(big.search({ query: "anything" })), [413, "output_too_large"]);
    assert.ok(pulled <= (LIMITS.outputBytes * 2) / 1024 + 2, `read ${pulled} KiB`);
    const waiting = [];
    const slow = createComposio({ file, files: sealedFiles(keychain), fetch: () => new Promise((resolve) => waiting.push(resolve)), limits: LIMITS });
    const four = Array.from({ length: 4 }, () => slow.search({ query: "anything" }).catch(() => {}));
    assert.deepEqual(await code(slow.search({ query: "anything" })), [429, "busy"]);
    for (const resolve of waiting) resolve(new Response("{}", { status: 500 }));
    await Promise.all(four);
  });

  it("errors reach the page as codes, never Composio's text", async () => {
    const r = await connected({ tools: {
      COMPOSIO_GET_TOOL_SCHEMAS: () => ({ data: { tool_schemas: { GITHUB_LIST_REPOS: REPOS } } }),
      COMPOSIO_MULTI_EXECUTE_TOOL: ({ tools }) => (tools[0].arguments.per_page === 1
        ? { error: "1 out of 1 tools failed", data: { results: [{ error: "No active connection found for toolkit(s) 'github'" }] } }
        : { error: `upstream said ${KEY}` }),
    } });
    assert.deepEqual(await code(r.api.run({ tool: "GITHUB_LIST_REPOS", args: { per_page: 1 } })), [409, "app_not_connected"]);
    const e = await r.api.run({ tool: "GITHUB_LIST_REPOS", args: { per_page: 2 } }).catch((x) => x);
    assert.deepEqual([e.status, e.body], [502, { error: "composio_failed" }]);
    assert.equal(JSON.stringify(e.body).includes(KEY), false);
  });

  it("an app's sign-in opens in the browser only on Composio's own https hosts", async () => {
    let link = "https://connect.composio.dev/link/abc";
    let clock = 0;
    const r = await connected({ now: () => (clock += 5000), tools: { COMPOSIO_MANAGE_CONNECTIONS: ({ toolkits }) => ({ data: { results: { [toolkits[0].name]: { redirect_url: link } } } }) } });
    assert.deepEqual(await r.api.connectApp({ toolkit: "github" }), { opened: true });
    assert.deepEqual(r.opened, ["https://connect.composio.dev/link/abc"]);
    assert.deepEqual(r.calls[0].args, { toolkits: [{ name: "github", action: "add" }] });
    for (const evil of ["http://connect.composio.dev/x", "https://composio.dev.evil.example/x", "file:///etc/passwd", "javascript:alert(1)", undefined]) {
      link = evil;
      assert.deepEqual(await code(r.api.connectApp({ toolkit: "github" })), [502, "composio_failed"]);
    }
    assert.equal(r.opened.length, 1);
    assert.deepEqual(await code(r.api.connectApp({ toolkit: "../x" })), [400, "invalid_request"]);
    assert.equal(isComposioLink("https://backend.composio.dev/s/x"), true);
    assert.equal(isComposioLink(["https://connect.composio.dev/x"]), false);
    clock = 0;
    const tabs = await connected({ now: () => clock, tools: { COMPOSIO_MANAGE_CONNECTIONS: () => ({ data: { results: { github: { redirect_url: "https://connect.composio.dev/l" } } } }) } });
    clock = 10_000;
    await tabs.api.connectApp({ toolkit: "github" });
    clock = 11_000;
    assert.deepEqual(await code(tabs.api.connectApp({ toolkit: "github" })), [429, "busy"]);
    assert.equal(tabs.opened.length, 1);
  });

  it("an answer without SSE framing reads the same, and a slow Composio is a timeout", async () => {
    const r = await connected({ sse: false, tools: { COMPOSIO_SEARCH_TOOLS: () => ({ data: { results: [] } }) } });
    assert.deepEqual(await r.api.search({ query: "anything" }), { apps: [], actions: [] });
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "asap-composio-"));
    const file = path.join(dir, "composio.json");
    sealedFiles(keychain).write(file, JSON.stringify({ key: KEY }));
    const hang = (url, init) => new Promise((_, reject) => init.signal.addEventListener("abort", () => reject(init.signal.reason)));
    const slow = createComposio({ file, files: sealedFiles(keychain), fetch: hang, limits: { ...LIMITS, quickMs: 30 } });
    assert.deepEqual(await code(slow.search({ query: "anything" })), [504, "composio_timeout"]);
  });

  it("maps JSON Schema types to the page's form fields", () => {
    assert.equal(propOf("n", { type: "number" }, false).type, "NUMBER");
    assert.equal(propOf("o", { type: "object" }, false).type, "JSON");
    assert.equal(propOf("u", { anyOf: [] }, false).type, "JSON");
    assert.equal(propOf("x", null, true).type, "JSON");
    assert.deepEqual(propOf("e", { type: "string", enum: ["a", 1] }, false).options, [{ label: "a", value: "a" }, { label: "1", value: 1 }]);
  });
});

describe("/api/integrations/composio* in the local API", () => {
  it("is served only with composio, behind the session, and says so in capabilities", async () => {
    const routes = Object.keys(composioRoutes({ composio: {}, readBody: async () => ({}) }));
    const session = { verify: (h) => h === "Bearer ok" };
    const registry = { list: () => [], stores: () => [], store: () => null };
    assert.deepEqual(routes.filter((r) => createLocalApi({ session, registry }).routes.includes(r)), []);
    const api = createLocalApi({ session, registry, composio: { status: () => ({ sealed: true, connected: false }) } });
    assert.deepEqual(routes.filter((r) => !api.routes.includes(r)), []);
    assert.equal((await api(new Request("app://osionos/api/integrations/composio"))).status, 401);
    const ok = await api(new Request("app://osionos/api/integrations/composio", { headers: { authorization: "Bearer ok" } }));
    assert.deepEqual(await ok.json(), { sealed: true, connected: false });
    assert.equal((await (await api(new Request("app://osionos/api/capabilities"))).json()).capabilities.composio, true);
  });
});
