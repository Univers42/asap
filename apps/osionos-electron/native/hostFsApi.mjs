// The HTTP gate of app://files/api/fs (groot ADR 0098), in the order the origin spike measured
// (research/files-origin-spike main.js:69-75). Cross-origin requests carry no Origin header in
// Electron 44, so the caller is told by `request.initiatorOrigin` and by the frame main stamped
// on it (`frameOf`, LF4). Nothing here sets an Access-Control-* header: the page at app://osionos
// is never meant to read an answer (LF1, LF3). `menu` asks main to draw a row menu from known ids (hostMenu).
import { isFsRel, readFsRequest } from "./.generated/hostfs/fs-wire.mjs";
import { GateRefusal } from "./hostFsSessions.mjs";
import { GIT_OPS, isGitCall } from "./hostFsGit.mjs";
import { TASK_OPS, isTaskCall } from "./hostFsTasks.mjs";
import { SERVE_OPS, isServeCall } from "./hostFsServe.mjs";
import { FILES_ORIGIN } from "./hostRoots.mjs";
import { readMenuFields } from "./hostMenu.mjs";
import guards from "../desktop-guards.js";

const SESSION = /^[a-f0-9]{32}$/;
const ROOT = /^[a-f0-9]{16}$/;
const ENCODER = new TextEncoder();

// Caveat: 1 MiB is the Connector's frame cap (FS_LIMITS.maxPayload), not a need; the largest
// read-only request is well under 1 KiB. Counted on streamed bytes: a lying content-length is moot.
export const MAX_BODY = 1024 * 1024;
// Caveat: 25 s is the spike's measured deadline (RESULT.md U2), not a tuned value. A poll whose
// frame is gone and whose stream cancel() never fires (unmeasured outside Linux) is held this long.
export const POLL_MS = 25_000;

const json = (status, body) => new Response(JSON.stringify(body), {
  status, headers: { "content-type": "application/json", "cache-control": "no-store" },
});

const isObject = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
const keysAre = (value, keys) => Object.keys(value).length === keys.length && keys.every((key) => Object.hasOwn(value, key));
const isCursor = (value) => Number.isSafeInteger(value) && value >= 0;
const isRoot = (value) => typeof value === "string" && ROOT.test(value);
const isRel = (value) => typeof value === "string" && value.length >= 1 && value.length <= 4096;

/** The body as text, or null past `max` bytes; the reader is cancelled the moment it overflows. */
async function readCapped(request, max) {
  if (!request.body) return "";
  const reader = request.body.getReader();
  const chunks = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > max) {
      await reader.cancel().catch(() => {});
      return null;
    }
    chunks.push(value);
  }
  return new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks));
}

// A machine's frame names it (MS26); whether it is a stored ssh system is the sessions' to say.
function readHello(message) {
  if (keysAre(message, ["op"])) return { op: "hello", machine: null };
  const named = keysAre(message, ["op", "machine"]) && typeof message.machine === "string" && guards.MACHINE_ID.test(message.machine);
  return named ? { op: "hello", machine: message.machine } : null;
}

/** The request as `{ op, session?, fields }`, or null when its shape is not one this API serves. */
function readCall(message) {
  if (!isObject(message) || typeof message.op !== "string") return null;
  const { op, session, ...fields } = message;
  if (op === "hello") return readHello(message);
  if (typeof session !== "string" || !SESSION.test(session)) return null;
  if (op === "chooseRoot") return keysAre(fields, []) ? { op, session, fields } : null;
  if (op === "allowEdits" || op === "makeReadOnly" || op === "asWorkspace") return keysAre(fields, ["root"]) && isRoot(fields.root) ? { op, session, fields } : null;
  if (["makePrivate", "chainCheck", "dismissChain", "unlockable", "makeFileWritable", "makeFileReadOnly"].includes(op)) {
    // One literal file: main never expands a glob, so `[` in a name is just a name (FC15).
    return keysAre(fields, ["root", "rel"]) && isRoot(fields.root) && fields.rel !== "" && isFsRel(fields.rel) ? { op, session, fields } : null;
  }
  if (op === "pageOf") return keysAre(fields, ["root", "rel"]) && isRoot(fields.root) && isRel(fields.rel) ? { op, session, fields } : null;
  if (op === "menu") {
    const read = readMenuFields(fields);
    return read ? { op, session, fields: read } : null;
  }
  // LF65: a move names what moves and the folder it goes into, never a new name; "" is the top.
  if (op === "move") {
    const shaped = keysAre(fields, ["root", "rel", "toDir"]) && isRoot(fields.root) && fields.rel !== "" && isFsRel(fields.rel) && isFsRel(fields.toDir);
    return shaped ? { op, session, fields } : null;
  }
  // MW21: a clip names one entry and a mode; a paste names only where to, never what it pastes.
  if (op === "clip" || op === "duplicate") {
    const keys = op === "clip" ? ["root", "rel", "mode"] : ["root", "rel"];
    const shaped = keysAre(fields, keys) && isRoot(fields.root) && fields.rel !== "" && isFsRel(fields.rel) && (op === "duplicate" || typeof fields.mode === "string");
    return shaped ? { op, session, fields } : null;
  }
  if (op === "paste") return keysAre(fields, ["root", "toDir"]) && isRoot(fields.root) && isFsRel(fields.toDir) ? { op, session, fields } : null;
  // MW69/MW70: a drag names its entry once, under a nonce; the drop names only the nonce and where to.
  if (op === "dragBegin") {
    const shaped = keysAre(fields, ["nonce", "root", "rel"]) && typeof fields.nonce === "string" && isRoot(fields.root) && fields.rel !== "" && isFsRel(fields.rel);
    return shaped ? { op, session, fields } : null;
  }
  if (op === "dragRevoke") return keysAre(fields, ["token"]) && typeof fields.token === "string" ? { op, session, fields } : null;
  if (op === "dropTransfer") {
    const shaped = keysAre(fields, ["token", "root", "toDir", "mode"]) && typeof fields.token === "string" && isRoot(fields.root) && isFsRel(fields.toDir) && typeof fields.mode === "string";
    return shaped ? { op, session, fields } : null;
  }
  // ADR 0109: the host actions name an entry, never a path; copyPath says which of its two texts.
  if (op === "reveal" || op === "openTerminal" || op === "preview" || op === "open" || op === "downloadCopy" || op === "openInBrowser") return keysAre(fields, ["root", "rel"]) && isRoot(fields.root) && isFsRel(fields.rel) ? { op, session, fields } : null;
  if (op === "copyPath") {
    const shaped = keysAre(fields, ["root", "rel", "relative"]) && isRoot(fields.root) && isFsRel(fields.rel) && typeof fields.relative === "boolean";
    return shaped ? { op, session, fields } : null;
  }
  // ADR 0109 U3: Source Control names entries by rel, never a path; hostFsGit owns the shapes.
  if (GIT_OPS.has(op)) return isRoot(fields.root) && isGitCall(op, fields) ? { op, session, fields } : null;
  // ADR 0109 U4 WB44: a run names a task by index and list hash, never by its command text.
  if (TASK_OPS.has(op)) return isRoot(fields.root) && isTaskCall(op, fields) ? { op, session, fields } : null;
  // ADR 0122: a live server is named by root and id, never by path or URL.
  if (SERVE_OPS.has(op)) return isRoot(fields.root) && isServeCall(op, fields) ? { op, session, fields } : null;
  if (op === "events") return keysAre(fields, ["after"]) && isCursor(fields.after) ? { op, session, fields } : null;
  const checked = readFsRequest(JSON.stringify({ id: 1, op, ...fields }));
  if (!checked) return null;
  const { id: _id, ...request } = checked;
  return { op, session, fields: request };
}

export function createFsApi({ sessions, frameOf, log = () => {}, pollMs = POLL_MS, maxBody = MAX_BODY }) {
  function refuse(status, reason) {
    log(`app://files/api/fs refused ${status}: ${reason}`);
    return json(status, { error: reason });
  }

  // The first refusal that applies, in the spike's order, or null when the caller is the files frame.
  function gate(request) {
    if (request.method === "OPTIONS") return refuse(403, "preflight");
    if (request.method !== "POST") return refuse(405, "method");
    const origin = request.headers.get("origin");
    if (origin !== null && origin !== FILES_ORIGIN) return refuse(403, "origin");
    if (request.initiatorOrigin !== undefined && request.initiatorOrigin !== FILES_ORIGIN) return refuse(403, "initiator");
    if (!/^application\/json\b/i.test(request.headers.get("content-type") ?? "")) return refuse(415, "content-type");
    return null;
  }

  function poll(session, frameKey, after) {
    const first = sessions.events(session, frameKey, after);
    if (first.events.length) return json(200, { ok: true, ...first });
    let timer = null;
    let unsubscribe = null;
    let done = false;
    const stop = () => {
      done = true;
      clearTimeout(timer);
      unsubscribe?.();
    };
    // A stream, not a late Response: its cancel() is the only signal of a removed or reloaded
    // frame on Electron 44 (request.signal aborted 0 of 4 times, RESULT.md U2).
    const body = new ReadableStream({
      start(ctrl) {
        const finish = () => {
          if (done) return;
          stop();
          let answer;
          try { answer = { ok: true, ...sessions.events(session, frameKey, after) }; } catch { answer = { error: "Interrupted" }; }
          ctrl.enqueue(ENCODER.encode(JSON.stringify(answer)));
          ctrl.close();
        };
        timer = setTimeout(finish, pollMs);
        unsubscribe = sessions.wait(session, frameKey, finish);
      },
      cancel: stop,
    });
    return new Response(body, { status: 200, headers: { "content-type": "application/json", "cache-control": "no-store" } });
  }

  async function serve(call, frameKey) {
    if (call.op === "hello") {
      const session = sessions.hello(frameKey, call.machine);
      return session ? json(200, { ok: true, session }) : refuse(400, "shape");
    }
    if (call.op === "events") return poll(call.session, frameKey, call.fields.after);
    return json(200, await sessions.call(call.session, frameKey, { op: call.op, ...call.fields }));
  }

  async function handle(request) {
    const refused = gate(request);
    if (refused) return refused;
    const frameKey = frameOf(request);
    if (!frameKey) return refuse(403, "frame");
    const text = await readCapped(request, maxBody).catch(() => undefined);
    if (text === null) return refuse(413, "too large");
    let message;
    try { message = JSON.parse(text); } catch { return refuse(400, "not json"); }
    const call = readCall(message);
    if (!call) return refuse(400, "shape");
    try {
      return await serve(call, frameKey);
    } catch (error) {
      if (error instanceof GateRefusal) return refuse(error.status, "session");
      log(`app://files/api/fs failed: ${error?.message ?? error}`);
      return json(500, { error: "Io" });
    }
  }

  return { handle };
}
