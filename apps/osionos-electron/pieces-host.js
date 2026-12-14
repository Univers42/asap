"use strict";
// The pieces host: a utilityProcess that runs Activepieces' official MIT pieces (P0 spike
// 2026-12-14). It is never the Activepieces server, whose build imports enterprise-licensed code.
// It opens no port: main sends { id, op, ... } on the parent port and gets { id, ok, result | error }.
// It holds a key only for the length of one call; main seals the keys (native/integrations.mjs).
// Caveat: the context is the framework's surface minus the AP server: store is per process and
// lost on exit, files are refused, and an action that calls the server API fails with its own error.
// Security review 2026-12-14 finding 9: Activepieces' FetchHttpClient.sendRequest sets
// process.env.NODE_TLS_REJECT_UNAUTHORIZED = "0" on every call (6 of the 7 pinned bundles), which turns
// off certificate checks for the whole process: anyone on the network path could read the keys.
// The variable is pinned to "1" before any piece loads, so that write does nothing.
// Caveat: this holds a piece to Node's own TLS checks only; a piece that passes its own agent with
// rejectUnauthorized: false is not caught here (none of the pinned bundles does, by grep).
function pinTlsChecks() {
  const env = { ...process.env };
  Object.defineProperty(env, "NODE_TLS_REJECT_UNAUTHORIZED", { get: () => "1", set: () => true, enumerable: true, configurable: false });
  process.env = env;
}
pinTlsChecks();

// Each piece's actions ASAP runs, by name (security review 2026-12-14, finding 1): text in, text out,
// to the provider's own API only. Left out on purpose: every custom_api_call (a free URL that would
// carry the stored key anywhere), any action that takes a URL or a file, and every write or delete
// on the provider's side (batches, files, agents). An action not listed here is unknown.
const PIECES = {
  "anthropic-claude": { load: () => require("@activepieces/piece-claude"), actions: ["ask_claude", "extract-structured-data", "count_tokens", "list_models"] },
  openai: { load: () => require("@activepieces/piece-openai"), actions: ["ask_chatgpt", "extract-structured-data", "classify_text", "analyze_sentiment", "create_embedding", "list_models"] },
  "google-gemini": { load: () => require("@activepieces/piece-google-gemini"), actions: ["generate_content", "chat_gemini", "generate_embeddings", "count_tokens", "list_models"] },
  "mistral-ai": { load: () => require("@activepieces/piece-mistral-ai"), actions: ["create_chat_completion", "generate_chat_completion", "create_embeddings", "moderate_text", "list_models"] },
  groq: { load: () => require("@activepieces/piece-groq"), actions: ["ask-ai", "groq_create_chat_completion", "groq_list_models"] },
  deepseek: { load: () => require("@activepieces/piece-deepseek"), actions: ["ask_deepseek"] },
  "perplexity-ai": { load: () => require("@activepieces/piece-perplexity-ai"), actions: ["ask-ai", "perplexity_ai_search_web", "perplexity_ai_list_models"] },
};
// Caveat: a provider failure is classified from its message text (401/403, 429); a provider that
// words them otherwise reads as piece_failed. The text itself never leaves this process.
function failureCode(e) {
  if (typeof e?.code === "string" && ["unknown_piece", "unknown_action", "unknown_prop", "not_a_dropdown", "unknown_op"].includes(e.code)) return e.code;
  const text = String(e?.message ?? e);
  if (/\b(401|403)\b|invalid[ _-]?(x-)?api[ _-]?key|unauthori[sz]ed|authentication/i.test(text)) return "provider_auth";
  if (/\b429\b|rate[ _-]?limit/i.test(text)) return "provider_rate_limited";
  return "piece_failed";
}
// Review finding 7: an answer over this is refused here, before it is copied to main.
const MAX_OUTPUT = 1024 * 1024;

// What the form can fill in; a piece prop of any other type is listed but not offered.
const FORM_TYPES = new Set(["SHORT_TEXT", "LONG_TEXT", "NUMBER", "CHECKBOX", "STATIC_DROPDOWN", "DROPDOWN", "JSON", "OBJECT", "ARRAY", "MARKDOWN"]);

const loaded = new Map();
function pieceOf(name) {
  if (!Object.hasOwn(PIECES, name)) throw Object.assign(new Error("unknown piece"), { code: "unknown_piece" });
  if (!loaded.has(name)) loaded.set(name, Object.values(PIECES[name].load()).find((v) => v && typeof v.actions === "function"));
  return loaded.get(name);
}

// A piece may offer several auth kinds (Mistral: key or gateway); the first secret key is the one used.
function authOf(piece) {
  const kinds = [piece.auth].flat().filter(Boolean);
  return kinds.find((a) => a.type === "SECRET_TEXT") ?? kinds[0] ?? null;
}

function propOf(name, p) {
  const options = p.type === "STATIC_DROPDOWN" ? (p.options?.options ?? []).map((o) => ({ label: String(o.label), value: o.value })) : undefined;
  return { name, type: p.type, displayName: p.displayName ?? name, description: p.description ?? "", required: Boolean(p.required), defaultValue: p.defaultValue ?? null, fillable: FORM_TYPES.has(p.type), ...(options ? { options } : {}) };
}

// The listed actions this piece version has, in the list's order.
const allowedActions = (name, piece) => { const all = piece.actions(); return PIECES[name].actions.filter((a) => Object.hasOwn(all, a)).map((a) => [a, all[a]]); };

function describe(name) {
  const piece = pieceOf(name);
  const auth = authOf(piece);
  return {
    name,
    displayName: piece.displayName,
    description: piece.description ?? "",
    auth: auth ? { type: auth.type, displayName: auth.displayName, description: auth.description ?? "" } : null,
    actions: allowedActions(name, piece).map(([key, a]) => ({
      name: key, displayName: a.displayName, description: a.description ?? "",
      classification: a.classification ?? null,
      props: Object.entries(a.props ?? {}).map(([k, p]) => propOf(k, p)),
    })),
  };
}

// SECRET_TEXT pieces read auth.secret_text; a piece with no auth gets none.
const authValue = (piece, secret) => (authOf(piece) && secret ? { type: authOf(piece).type, secret_text: secret } : undefined);

const store = new Map();
function contextFor(piece, secret, propsValue) {
  return {
    auth: authValue(piece, secret),
    propsValue,
    store: { get: async (k) => store.get(k) ?? null, put: async (k, v) => (store.set(k, v), v), delete: async (k) => { store.delete(k); } },
    files: { write: async () => { throw new Error("Files are not available to a piece in ASAP yet."); } },
    server: { apiUrl: "http://127.0.0.1:9/", publicUrl: "http://127.0.0.1:9/", token: "" },
    run: { id: "asap", stop: () => {}, pause: () => {}, respond: () => {} },
    project: { id: "asap", externalId: async () => undefined },
    flows: { current: { id: "asap", version: { id: "asap" } } },
    connections: { get: async () => null },
    tags: { add: async () => {} },
    output: { update: async () => {} },
    executionType: "BEGIN",
    generateResumeUrl: () => "",
  };
}

function actionOf(pieceName, action) {
  const piece = pieceOf(pieceName);
  const found = allowedActions(pieceName, piece).find(([key]) => key === action);
  if (!found) throw Object.assign(new Error("unknown action"), { code: "unknown_action" });
  return { piece, act: found[1] };
}

// Only the props the action declares and the form can fill reach the piece (review finding 8).
function declaredProps(act, props) {
  const given = props && typeof props === "object" && !Array.isArray(props) ? props : {};
  const allowed = new Set(Object.entries(act.props ?? {}).filter(([, p]) => FORM_TYPES.has(p.type)).map(([k]) => k));
  const stray = Object.keys(given).find((k) => !allowed.has(k));
  if (stray !== undefined) throw Object.assign(new Error("unknown prop"), { code: "unknown_prop" });
  return Object.fromEntries(Object.entries(given));
}

const ops = {
  catalog: () => Object.keys(PIECES).map(describe),
  async run({ piece: name, action, secret, props }) {
    const { piece, act } = actionOf(name, action);
    return act.run(contextFor(piece, secret, declaredProps(act, props)));
  },
  // A DROPDOWN's choices depend on the key (the provider's model list).
  async options({ piece: name, action, prop, secret, props }) {
    const { piece, act } = actionOf(name, action);
    const p = act.props?.[prop];
    if (!p || p.type !== "DROPDOWN" || typeof p.options !== "function") throw Object.assign(new Error("not a dropdown"), { code: "not_a_dropdown" });
    const given = declaredProps(act, props);
    const r = await p.options({ ...given, auth: authValue(piece, secret) }, contextFor(piece, secret, given));
    return { disabled: Boolean(r?.disabled), placeholder: r?.placeholder ?? null, options: (r?.options ?? []).map((o) => ({ label: String(o.label), value: o.value })) };
  },
};

async function handle(message) {
  const { id, op } = message ?? {};
  if (!Object.hasOwn(ops, op)) return { id, ok: false, error: { code: "unknown_op" } };
  try {
    const result = await ops[op](message);
    if ((JSON.stringify(result ?? null) ?? "").length > MAX_OUTPUT) return { id, ok: false, error: { code: "output_too_large" } };
    return { id, ok: true, result };
  } catch (e) {
    return { id, ok: false, error: { code: failureCode(e) } };
  }
}

// utilityProcess has process.parentPort; a plain fork (the tests) has process.send.
if (process.parentPort) process.parentPort.on("message", (event) => handle(event.data).then((r) => process.parentPort.postMessage(r)));
else if (process.send) process.on("message", (m) => handle(m).then((r) => process.send(r)));

module.exports = { PIECES, handle };
