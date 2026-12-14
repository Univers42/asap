// Connected apps in the files edition (integrations plan P1, ruling integrations IN1–IN45):
// Activepieces' official pieces run in pieces-host.js, a utilityProcess with no port (IN1, IN13).
// Main keeps each app's key in one sealed 0600 file (IN7, IN9) and hands it to the host for one call;
// no response, log or error carries it (the connection list has no key field, and every host
// answer is scrubbed of the key before it leaves main).
import { randomUUID } from "node:crypto";
import { ApiError } from "./pageFiles.mjs";

// Caveat: wall-clock bounds. A model that writes for over two minutes is cut and the host restarted
// (a piece cannot be cancelled from outside); raise LIMITS.runMs, not the guard.
export const LIMITS = Object.freeze({ runMs: 120_000, quickMs: 20_000, idleMs: 300_000, inFlight: 4, outputBytes: 1024 * 1024, propsBytes: 256 * 1024, revivals: 3, revivalWindowMs: 60_000 });
const SECRET = /^[\x20-\x7e]{1,4096}$/;
const LABEL = /^[^\x00-\x1f\x7f]{1,80}$/;
const NAME = /^[\w.-]{1,128}$/;
const json = (status, body) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const bad = (field) => { throw new ApiError(400, { error: "invalid_request", field }); };

// startHost({ onMessage, onExit }) => { post(message), kill() }: main forks pieces-host.js.
export function createPiecesHost({ startHost, limits = LIMITS, now = Date.now }) {
  let host = null;
  let nextId = 1;
  let idleTimer = null;
  let crashes = [];
  const pending = new Map();

  function settleAll(error) {
    for (const { reject, timer } of pending.values()) { clearTimeout(timer); reject(error); }
    pending.clear();
  }

  function stop() {
    clearTimeout(idleTimer);
    const running = host;
    host = null;
    settleAll(new ApiError(503, { error: "pieces_host_stopped" }));
    running?.kill();
  }

  function armIdle() {
    clearTimeout(idleTimer);
    if (pending.size === 0) idleTimer = setTimeout(stop, limits.idleMs);
  }

  function ensure() {
    if (host) return host;
    // Caveat: a host that dies on start more than `revivals` times a minute is left down for the
    // rest of that minute, so a broken install cannot spin the CPU; the next call after it retries.
    crashes = crashes.filter((at) => now() - at < limits.revivalWindowMs);
    if (crashes.length >= limits.revivals) throw new ApiError(503, { error: "pieces_host_failing" });
    const started = startHost({
      onMessage: (m) => {
        const call = pending.get(m?.id);
        if (!call) return;
        pending.delete(m.id);
        clearTimeout(call.timer);
        call.resolve(m);
        armIdle();
      },
      onExit: () => {
        if (host !== started) return;
        host = null;
        crashes.push(now());
        settleAll(new ApiError(502, { error: "pieces_host_exited" }));
      },
    });
    host = started;
    return host;
  }

  function call(message, ms) {
    if (pending.size >= limits.inFlight) return Promise.reject(new ApiError(429, { error: "busy" }));
    let running;
    try { running = ensure(); } catch (e) { return Promise.reject(e); }
    clearTimeout(idleTimer);
    const id = nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new ApiError(504, { error: "piece_timeout" }));
        // The stuck call keeps running inside the host; only a new host frees it.
        if (host === running) { host = null; running.kill(); settleAll(new ApiError(502, { error: "pieces_host_exited" })); }
      }, ms);
      pending.set(id, { resolve, reject, timer });
      running.post({ ...message, id });
    });
  }

  return { call, stop, running: () => Boolean(host) };
}

// A second fence behind the host's code-only errors: an answer that echoes the key, as typed, JSON-
// escaped, URL-encoded or base64 (security review finding 3), has it replaced before the page sees it.
// Caveat: a key split across fields, or base64 of the key inside longer text at another byte
// alignment, is not seen; the host's action allowlist is what keeps the key from such answers.
export function scrubbed(value, secret) {
  let text = JSON.stringify(value ?? null);
  if (!secret) return text;
  const base64 = Buffer.from(secret).toString("base64");
  const forms = new Set([secret, JSON.stringify(secret).slice(1, -1), encodeURIComponent(secret), base64, base64.replace(/=+$/, "")]);
  for (const form of forms) if (form) text = text.split(form).join("[key]");
  return text;
}
const STATUS = { unknown_piece: 404, unknown_action: 404, unknown_prop: 400, not_a_dropdown: 404, unknown_op: 400, output_too_large: 413, provider_auth: 502, provider_rate_limited: 502 };

// file: the sealed record; files: desktop-seal's sealedFiles(safeStorage).
// confirm({ app, needsKey }) resolves true only on the owner's yes in a native dialog.
export function createIntegrations({ file, files, host, confirm = async () => false, limits = LIMITS }) {
  let catalog = null;

  function records() {
    let read;
    try { read = files.read(file); } catch (e) { if (e?.code === "KEYCHAIN_LOCKED") throw new ApiError(503, { error: "keychain_locked" }); throw e; }
    if (!read) return [];
    try {
      const list = JSON.parse(read.text)?.connections;
      return Array.isArray(list) ? list.filter((c) => c && typeof c.id === "string" && typeof c.piece === "string") : [];
    } catch { return []; } // a hand-edited file reads as empty; JSON.parse's message would quote the keys
  }
  const save = (list) => files.write(file, JSON.stringify({ version: 1, connections: list }));
  const shown = (c) => ({ id: c.id, piece: c.piece, label: c.label, createdAt: c.createdAt });

  async function ask(message, secret, ms) {
    const answer = await host.call(message, ms);
    if (!answer.ok) {
      const code = Object.hasOwn(STATUS, answer.error?.code) ? answer.error.code : "piece_failed";
      throw new ApiError(STATUS[code] ?? 502, { error: code });
    }
    const text = scrubbed(answer.result, secret);
    if (text.length > limits.outputBytes) throw new ApiError(413, { error: "output_too_large" });
    return JSON.parse(text);
  }

  async function pieces() {
    catalog ??= await ask({ op: "catalog" }, null, limits.quickMs);
    return catalog;
  }
  async function pieceNamed(name) {
    const piece = (await pieces()).find((p) => p.name === name);
    if (!piece) throw new ApiError(404, { error: "unknown_piece" });
    return piece;
  }

  function connection(id) {
    const c = records().find((r) => r.id === id);
    if (!c) throw new ApiError(404, { error: "connection_not_found" });
    return { piece: c.piece, secret: c.secret };
  }

  function props(value) {
    if (value === undefined) return {};
    if (!value || typeof value !== "object" || Array.isArray(value)) bad("props");
    if (JSON.stringify(value).length > limits.propsBytes) bad("props");
    return value;
  }

  return {
    pieces,
    status: () => ({ sealed: files.sealed, connections: records().map(shown) }),

    async connect(input) {
      const { piece: name, label, secret } = input && typeof input === "object" ? input : {};
      if (typeof name !== "string" || !NAME.test(name)) bad("piece");
      const piece = await pieceNamed(name);
      if (!piece.auth) bad("piece");
      if (typeof secret !== "string" || !SECRET.test(secret)) bad("secret");
      const shownLabel = label === undefined || label === "" ? piece.displayName : label;
      if (typeof shownLabel !== "string" || !LABEL.test(shownLabel)) bad("label");
      // The owner says yes before the key goes anywhere (review finding 5); then a key that cannot
      // list the provider's models is refused before it is kept.
      const probe = piece.actions.find((a) => /^(\w+_)?list_models$/.test(a.name));
      if ((await confirm({ app: piece.displayName, checks: Boolean(probe) })) !== true) throw new ApiError(403, { error: "declined" });
      if (probe) {
        try { await ask({ op: "run", piece: name, action: probe.name, secret, props: {} }, secret, limits.quickMs); }
        catch (e) { if (e instanceof ApiError && e.body?.error === "provider_auth") throw new ApiError(400, { error: "key_refused" }); throw e; }
      }
      const record = { id: randomUUID(), piece: name, label: shownLabel, secret, createdAt: new Date().toISOString() };
      const sealed = save([...records(), record]);
      return { sealed, connection: shown(record), verified: Boolean(probe) };
    },

    disconnect(id) {
      const list = records();
      if (!list.some((c) => c.id === id)) throw new ApiError(404, { error: "connection_not_found" });
      save(list.filter((c) => c.id !== id));
    },

    async run(input) {
      const { action } = input && typeof input === "object" ? input : bad("body");
      if (typeof action !== "string" || !NAME.test(action)) bad("action");
      const { piece, secret } = connection(input.connectionId);
      return { output: await ask({ op: "run", piece, action, secret, props: props(input.props) }, secret, limits.runMs) };
    },

    async options(input) {
      const { action, prop } = input && typeof input === "object" ? input : bad("body");
      if (typeof action !== "string" || !NAME.test(action)) bad("action");
      if (typeof prop !== "string" || !NAME.test(prop)) bad("prop");
      const { piece, secret } = connection(input.connectionId);
      return ask({ op: "options", piece, action, prop, secret, props: props(input.props) }, secret, limits.quickMs);
    },
  };
}

// /api/integrations/* for localApi (signed-in routes only).
export function integrationRoutes({ integrations, readBody }) {
  return {
    "GET /api/integrations/pieces": async () => json(200, { pieces: await integrations.pieces() }),
    "GET /api/integrations/connections": () => json(200, integrations.status()),
    "POST /api/integrations/connections": async (req) => json(200, await integrations.connect(await readBody(req, 64 * 1024))),
    "DELETE /api/integrations/connections/:id": (req, url, id) => { integrations.disconnect(id); return new Response(null, { status: 204 }); },
    "POST /api/integrations/run": async (req) => json(200, await integrations.run(await readBody(req, 1024 * 1024))),
    "POST /api/integrations/options": async (req) => json(200, await integrations.options(await readBody(req, 1024 * 1024))),
  };
}
