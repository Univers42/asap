// Composio with the owner's own key (integrations plan D3, ruling integrations IN29): the key is
// sealed in main like a piece's key, and main alone talks to Composio's hosted MCP endpoint. Only the
// four tools in TOOLS are ever called. The remote bash, workbench and proxy tools would run code or
// reach any URL on Composio's side with the owner's logins, so ASAP never calls them, and a page
// cannot name a COMPOSIO_* tool to run. Every app tool waits on the owner's yes in a native box that
// names it (security review C1): the catalog holds code runners and URL fetchers under app names
// (DAYTONA_EXECUTE_COMMAND, OPENWEB_NINJA_FETCH_WEB_PAGE, census 2026-12-14), so no name list could
// fence them, and a page alone must not run a signed-in app. Answers reach the page scrubbed of the
// key, errors as codes.
import { rmSync } from "node:fs";
import { ApiError } from "./pageFiles.mjs";
import { LIMITS, scrubbed } from "./integrations.mjs";
import { readBounded } from "./boundedRead.mjs";

export const COMPOSIO_URL = "https://connect.composio.dev/mcp";
const TOOLS = new Set(["COMPOSIO_SEARCH_TOOLS", "COMPOSIO_GET_TOOL_SCHEMAS", "COMPOSIO_MANAGE_CONNECTIONS", "COMPOSIO_MULTI_EXECUTE_TOOL"]);
const SECRET = /^[\x21-\x7e]{8,4096}$/;
const SLUG = /^[A-Z][A-Z0-9_]{2,127}$/;
const TOOLKIT = /^[a-z0-9][a-z0-9_-]{0,63}$/;
const QUERY = /^[^\x00-\x1f\x7f]{2,300}$/;
const MAX_TOOLS = 20;
const SIGN_IN_GAP_MS = 3000;
const bad = (field) => { throw new ApiError(400, { error: "invalid_request", field }); };
const fail = (status, code) => { throw new ApiError(status, { error: code }); };
const plainObject = (v) => Boolean(v) && typeof v === "object" && !Array.isArray(v);

// A sign-in page Composio hands back is opened in the owner's browser only on Composio's own https hosts.
export function isComposioLink(link) {
  if (typeof link !== "string") return false;
  try { const u = new URL(link); return u.protocol === "https:" && (u.hostname === "composio.dev" || u.hostname.endsWith(".composio.dev")); }
  catch { return false; }
}

// One JSON Schema property as the form field the page already draws for a piece's prop.
export function propOf(name, schema, required) {
  const s = plainObject(schema) ? schema : {};
  const base = { name, displayName: typeof s.title === "string" ? s.title : name, description: typeof s.description === "string" ? s.description.slice(0, 500) : "", required, defaultValue: s.default ?? null, fillable: true };
  if (Array.isArray(s.enum) && s.enum.length > 0 && s.enum.every((v) => typeof v === "string" || typeof v === "number")) {
    return { ...base, type: "STATIC_DROPDOWN", options: s.enum.map((v) => ({ label: String(v), value: v })) };
  }
  const type = { string: "SHORT_TEXT", integer: "NUMBER", number: "NUMBER", boolean: "CHECKBOX" }[s.type] ?? "JSON";
  return { ...base, type };
}

export function actionOf(schema) {
  const input = plainObject(schema.input_schema) ? schema.input_schema : {};
  const required = new Set(Array.isArray(input.required) ? input.required : []);
  const props = Object.entries(plainObject(input.properties) ? input.properties : {}).map(([n, s]) => propOf(n, s, required.has(n)));
  return { name: schema.tool_slug, displayName: schema.tool_slug, description: typeof schema.description === "string" ? schema.description.slice(0, 1000) : "", classification: null, toolkit: String(schema.toolkit ?? "").toLowerCase(), props };
}

// Caveat: Composio's error text is matched by words to tell "the app is not connected" from any other
// failure; if Composio rewords it, that case reads as composio_failed, which is still an error shown.
function codeFor(text) {
  return /no active connection/i.test(String(text)) ? [409, "app_not_connected"] : [502, "composio_failed"];
}

// The JSON-RPC answer in a plain or SSE body: an SSE stream may carry notifications before it.
function answerIn(text) {
  const frames = text.split("\n").filter((l) => l.startsWith("data:")).map((l) => l.slice(5));
  for (const frame of frames.length ? frames : [text]) {
    try { const body = JSON.parse(frame); if (body && (body.result || body.error) && body.id === 1) return body; } catch { /* next frame */ }
  }
  return null;
}

// file: the sealed key; files: desktop-seal's sealedFiles(safeStorage). confirm() is the owner's yes
// to the disclosure (IN29), confirmRun({ tool, app, fields }) to one tool run; openExternal(url) opens
// Composio's sign-in page in the owner's browser.
export function createComposio({ file, files, confirm = async () => false, confirmRun = async () => false, openExternal = async () => {}, fetch = globalThis.fetch, limits = LIMITS, now = Date.now }) {
  let inFlight = 0;
  let lastSignIn = -Infinity;
  function savedKey() {
    let read;
    try { read = files.read(file); } catch (e) { if (e?.code === "KEYCHAIN_LOCKED") fail(503, "keychain_locked"); throw e; }
    try { const key = read && JSON.parse(read.text)?.key; return typeof key === "string" ? key : null; } catch { return null; }
  }
  function keyOrFail() { return savedKey() ?? fail(409, "composio_not_connected"); }

  // Caveat: wall-clock bound per call; Composio's own slow tool past limits.runMs reads as composio_timeout
  // although it may still finish on Composio's side.
  // Caveat: the in-flight cap (security review C3) counts calls, not their cost; four slow runs hold
  // every slot until they end or time out, and a fifth call answers busy meanwhile.
  async function rpc(key, method, params, ms) {
    if (inFlight >= limits.inFlight) fail(429, "busy");
    inFlight += 1;
    try { return await exchange(key, method, params, ms); } finally { inFlight -= 1; }
  }

  async function exchange(key, method, params, ms) {
    const signal = AbortSignal.timeout(ms);
    let response;
    let text;
    try {
      response = await fetch(COMPOSIO_URL, { method: "POST", signal, redirect: "error",
        headers: { "content-type": "application/json", accept: "application/json, text/event-stream", "x-consumer-api-key": key },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) });
      if (response.status === 401 || response.status === 403) fail(502, "composio_auth");
      if (response.status === 429) fail(502, "provider_rate_limited");
      // Counted as it arrives (security review C2): a huge answer is cut, never buffered whole.
      text = await readBounded(response.body, limits.outputBytes * 2);
    } catch (e) {
      if (e instanceof ApiError) throw e;
      fail(signal.aborted ? 504 : 502, signal.aborted ? "composio_timeout" : "composio_unreachable");
    }
    if (text === null) fail(413, "output_too_large");
    if (!response.ok) fail(502, "composio_failed");
    const body = answerIn(text);
    if (!body || body.error) fail(502, "composio_failed");
    return body.result;
  }

  async function tool(key, name, args, ms = limits.quickMs) {
    if (!TOOLS.has(name)) throw new Error(`composio: ${name} is not a tool ASAP calls`);
    const result = await rpc(key, "tools/call", { name, arguments: args }, ms);
    let data;
    try { data = JSON.parse(result.content?.[0]?.text ?? "null"); } catch { fail(502, "composio_failed"); }
    if (result.isError || data?.successful === false) {
      const [status, code] = codeFor(data?.data?.results?.[0]?.error ?? data?.error);
      fail(status, code);
    }
    return data?.data ?? {};
  }

  async function schemas(key, slugs) {
    if (slugs.length === 0) return {};
    return (await tool(key, "COMPOSIO_GET_TOOL_SCHEMAS", { tool_slugs: slugs })).tool_schemas ?? {};
  }

  const shown = (value, key) => {
    const text = scrubbed(value, key);
    if (text.length > limits.outputBytes) fail(413, "output_too_large");
    return JSON.parse(text);
  };

  return {
    status: () => ({ sealed: files.sealed, connected: Boolean(savedKey()) }),

    async connect(input) {
      const secret = plainObject(input) ? input.secret : undefined;
      if (typeof secret !== "string" || !SECRET.test(secret)) bad("secret");
      // A kept key is replaced only through Disconnect first (security review C4), so a page cannot
      // swap in another account's key behind the same box the owner saw the first time.
      if (savedKey()) fail(409, "composio_connected");
      if ((await confirm()) !== true) fail(403, "declined");
      let listed;
      try { listed = await rpc(secret, "tools/list", {}, limits.quickMs); }
      catch (e) { if (e instanceof ApiError && e.body?.error === "composio_auth") fail(400, "key_refused"); throw e; }
      const names = new Set((listed.tools ?? []).map((t) => t?.name));
      if (![...TOOLS].every((n) => names.has(n))) fail(502, "composio_unsupported");
      return { sealed: files.write(file, JSON.stringify({ version: 1, key: secret, createdAt: new Date().toISOString() })) };
    },

    disconnect() { rmSync(file, { force: true }); },

    async search(input) {
      const query = plainObject(input) ? input.query : undefined;
      if (typeof query !== "string" || !QUERY.test(query.trim())) bad("query");
      const key = keyOrFail();
      const data = await tool(key, "COMPOSIO_SEARCH_TOOLS", { queries: [{ use_case: query.trim() }] });
      const found = (data.results ?? []).flatMap((r) => [...(r.primary_tool_slugs ?? []), ...(r.related_tool_slugs ?? [])]);
      const slugs = [...new Set(found.filter((s) => typeof s === "string" && SLUG.test(s) && !s.startsWith("COMPOSIO_")))].slice(0, MAX_TOOLS);
      const given = plainObject(data.tool_schemas) ? data.tool_schemas : {};
      const missing = slugs.filter((s) => !given[s]?.hasFullSchema);
      const all = { ...given, ...(await schemas(key, missing)) };
      const actions = slugs.filter((s) => plainObject(all[s]) && all[s].tool_slug === s).map((s) => actionOf(all[s]));
      const apps = (data.toolkit_connection_statuses ?? []).filter((t) => typeof t?.toolkit === "string" && TOOLKIT.test(t.toolkit))
        .map((t) => ({ toolkit: t.toolkit, description: String(t.description ?? "").slice(0, 300), connected: t.has_active_connection === true }));
      return shown({ apps, actions }, key);
    },

    async connectApp(input) {
      const toolkit = plainObject(input) ? input.toolkit : undefined;
      if (typeof toolkit !== "string" || !TOOLKIT.test(toolkit)) bad("toolkit");
      // Caveat: one sign-in page per SIGN_IN_GAP_MS (security review C3), so a looping page cannot
      // flood the browser with tabs; an owner clicking twice that fast gets busy once.
      if (now() - lastSignIn < SIGN_IN_GAP_MS) fail(429, "busy");
      lastSignIn = now();
      const data = await tool(keyOrFail(), "COMPOSIO_MANAGE_CONNECTIONS", { toolkits: [{ name: toolkit, action: "add" }] });
      const link = data.results?.[toolkit]?.redirect_url;
      if (!isComposioLink(link)) fail(502, "composio_failed");
      await openExternal(link);
      return { opened: true };
    },

    async run(input) {
      const { tool: slug, args = {} } = plainObject(input) ? input : bad("body");
      if (typeof slug !== "string" || !SLUG.test(slug) || slug.startsWith("COMPOSIO_")) bad("tool");
      if (!plainObject(args) || JSON.stringify(args).length > limits.propsBytes) bad("args");
      const key = keyOrFail();
      const schema = (await schemas(key, [slug]))[slug];
      if (!plainObject(schema)) fail(404, "unknown_action");
      const declared = new Set(actionOf(schema).props.map((p) => p.name));
      if (Object.keys(args).some((n) => !declared.has(n))) fail(400, "unknown_prop");
      const app = String(schema.toolkit ?? slug.split("_")[0]).toLowerCase();
      if ((await confirmRun({ tool: slug, app, fields: Object.keys(args) })) !== true) fail(403, "declined");
      const data = await tool(key, "COMPOSIO_MULTI_EXECUTE_TOOL", { tools: [{ tool_slug: slug, arguments: args }], thought: "Run from ASAP Settings." }, limits.runMs);
      // Caveat: the result's own field is taken as `response`, else the whole item; a reshaped answer
      // still reaches the page, only less tidy.
      const item = data.results?.[0] ?? {};
      if (item.error) fail(...codeFor(item.error));
      return shown({ output: item.response ?? item }, key);
    },
  };
}

const json = (status, body) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

// /api/integrations/composio* for localApi (signed-in routes only).
export function composioRoutes({ composio, readBody }) {
  return {
    "GET /api/integrations/composio": () => json(200, composio.status()),
    "POST /api/integrations/composio": async (req) => json(200, await composio.connect(await readBody(req, 64 * 1024))),
    "DELETE /api/integrations/composio": () => { composio.disconnect(); return new Response(null, { status: 204 }); },
    "POST /api/integrations/composio/search": async (req) => json(200, await composio.search(await readBody(req, 64 * 1024))),
    "POST /api/integrations/composio/connect-app": async (req) => json(200, await composio.connectApp(await readBody(req, 64 * 1024))),
    "POST /api/integrations/composio/run": async (req) => json(200, await composio.run(await readBody(req, 1024 * 1024))),
  };
}
