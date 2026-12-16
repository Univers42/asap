// The live server's ops on a local root (ADR 0122, ruling html-live-preview HL19-HL34, asap #244). A
// start is refused for a broad root (HL28), asked in main's own box on every start with Cancel first
// (HL29), and opens the server's URL in the default browser after the yes. The frame names a root and a
// server id, never a path or a URL; it sees its root's servers and their request logs (HL34).
// Caveat: the broad-root test compares realpaths case-folded off Linux, so on a case-sensitive Mac
// volume a folder named "documents" beside "Documents" is refused too. That over-refusal is safe.
import fsp from "node:fs/promises";
import path from "node:path";
import { fsFail } from "./.generated/hostfs/fs-errors.mjs";
import { createLoopbackServers, MAX_SERVERS } from "./loopbackServer.mjs";
import { refusalOf, refusedFor } from "./hostFsWhy.mjs";

export const SERVE_OPS = new Set(["serves", "serveStart", "serveStop", "serveOpen"]);
// Many requests in a burst (a page and its assets) reach the frame as one "serves" event.
export const COALESCE_MS = 250;
const SHIELDED = ["Documents", "Downloads", "Desktop"];

const exactly = (fields, keys) => Object.keys(fields).length === keys.length && keys.every((key) => Object.hasOwn(fields, key));

/** Whether `fields` (beside a checked root) is a shape the serve op `op` takes. */
export function isServeCall(op, fields) {
  if (op === "serves" || op === "serveStart") return exactly(fields, ["root"]);
  if (op === "serveStop" || op === "serveOpen") return exactly(fields, ["root", "id"]) && Number.isSafeInteger(fields.id) && fields.id > 0;
  return false;
}

/** HL28: a filesystem root, the home folder or a folder above it, or one of its three shielded folders. */
export function isBroadRoot(real, home, platform = process.platform) {
  const fold = platform === "linux" ? (value) => path.resolve(value) : (value) => path.resolve(value).toLowerCase();
  const target = fold(real);
  if (path.parse(target).root === target) return true;
  const own = fold(home);
  if (own === target || own.startsWith(target + path.sep)) return true;
  return SHIELDED.some((name) => fold(path.join(home, name)) === target);
}

/**
 * deps: rootOf, inOneBox, broadcast (from the session factory), confirmServe({ name, path }) => yes,
 * openUrl(url), home. Answers { call, stopRoot, stopAll }.
 */
export function createServeOps({ rootOf, inOneBox, broadcast, confirmServe, openUrl, home, platform = process.platform, createServers = createLoopbackServers, timers = globalThis }) {
  let pending = null;
  const changed = () => {
    if (pending) return;
    pending = timers.setTimeout(() => { pending = null; broadcast({ op: "serves" }); }, COALESCE_MS);
    pending.unref?.();
  };
  const servers = createServers({ onChange: changed });
  let homeReal = null;
  const homeOf = async () => (homeReal ??= await fsp.realpath(home).catch(() => home));
  const ownedBy = (root, id) => servers.list().find((entry) => entry.id === id && entry.rootId === root) ?? null;

  async function start(root) {
    // No browser was measured on Windows (HL20), so no server starts there.
    if (platform === "win32") throw refusedFor("platform");
    const real = await rootOf(root);
    if (isBroadRoot(real, await homeOf(), platform)) throw refusedFor("broad");
    // Not worth a box when it cannot start; servers.start checks again for a start that raced this one.
    if (servers.list().length >= MAX_SERVERS) throw refusedFor("limit");
    const asked = await inOneBox(() => confirmServe({ name: path.basename(real), path: real }));
    if (asked.refused) throw refusedFor("busy");
    if (asked.answer !== true) throw refusedFor("declined");
    // The folder may have moved while the box was open: what is served is its realpath now.
    const now = await rootOf(root);
    if (now !== real) throw refusedFor("declined");
    const started = await servers.start({ root: real, name: path.basename(real), rootId: root });
    if (started.refused) throw refusedFor(started.refused);
    await Promise.resolve(openUrl(started.url)).catch(() => {});
    return { ok: true, id: started.id, url: started.url };
  }

  async function call(request) {
    try {
      await rootOf(request.root);
      if (request.op === "serveStart") return await start(request.root);
      if (request.op === "serves") return { ok: true, servers: servers.list().filter((entry) => entry.rootId === request.root) };
      const entry = ownedBy(request.root, request.id);
      if (!entry) throw fsFail("NotFound");
      if (request.op === "serveStop") servers.stop(entry.id);
      else await openUrl(entry.url);
      return { ok: true };
    } catch (error) {
      return refusalOf(error);
    }
  }

  return { call, stopRoot: (rootId) => servers.stopRoot(rootId), stopAll: () => servers.stopAll() };
}
