// The files edition's /api/systems (Systems & data P1, DESIGN §5 "Local API (additive)"): the
// cards of Settings → Systems & data, derived from the attached databases and the systems the
// owner named (desktop-systems.js). A system answers id, label and kind, never its host (F10).
// Only stored systems can be removed; a derived server or Unsorted goes when its databases do.
// A machine (kind "ssh") adds its link's face, route names only (ruling machines-ssh MS35).
import { LOCAL_SYSTEM, groupMounts } from "./systemGroups.mjs";

const json = (status, body) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const ERRORS = { 403: "system_declined", 404: "not_found", 500: "systems_unreadable", 503: "locked" };

// The stored systems, or none when systems.json cannot be read: the databases still list, placed
// by their address alone, and /api/systems answers the failure.
export function readableSystems(systems) {
  try { return systems.records(); } catch (e) {
    if (!e?.status) throw e;
    console.error("[files] systems.json unreadable:", e.message);
    return [];
  }
}

const countOf = (group) => group.apps.reduce((sum, app) => sum + app.mounts.length, 0);

function inUse(count) {
  const one = count === 1;
  return json(409, { error: "system_in_use", message: `${count} attached database${one ? "" : "s"} still belong${one ? "s" : ""} to this system; detach ${one ? "it" : "them"} first.` });
}

// systems: the store (records, find, add, remove). databases: the attached databases (records).
// machines: the machine registry, or null where machines are off (Windows, MS27): then an ssh add is
// refused before the store opens a box or runs ssh-keyscan. readBody(request): localApi's size-capped JSON reader.
export function systemRoutes({ systems, databases, machines = null, readBody }) {
  // A store refusal may name its own error (a machine add's busy, unreachable, routes_disagree,
  // system_exists) and carry route-name details; otherwise the status decides.
  const failed = (e) => {
    if (!e?.status) throw e;
    return json(e.status, { error: e.error ?? ERRORS[e.status] ?? "system_refused", message: e.message, ...(e.details ? { details: e.details } : {}) });
  };
  const groups = () => groupMounts(databases.records(), systems.records());
  const row = (g) => ({ ...g.system, ...(g.system.kind === "ssh" ? machines?.face(g.system.id) : null), databases: countOf(g) });
  return {
    "GET /api/systems": () => {
      try {
        return json(200, { systems: groups().map(row) });
      } catch (e) { return failed(e); }
    },
    "POST /api/systems": async (req) => {
      const body = await readBody(req);
      if (body?.kind === "ssh" && !machines) return json(422, { error: "system_refused", message: "This ASAP does not add machines over ssh on this computer." });
      try {
        const { id, label, kind } = await systems.add(body);
        // The first connection starts now, in the background (DESIGN §4.2).
        if (kind === "ssh") machines?.link(id);
        return json(201, { system: { id, label, kind } });
      } catch (e) { return failed(e); }
    },
    // The link shares its own 10 s reset limit (MS16), so a page that hammers this dials once.
    "POST /api/systems/:id/connect": (req, url, id) => {
      const answer = machines?.connect(id);
      return answer ? json(200, answer) : json(404, { error: "not_found" });
    },
    "DELETE /api/systems/:id": async (req, url, id) => {
      try {
        const stored = id !== LOCAL_SYSTEM.id ? systems.find(id) : null;
        const group = stored ? groups().find((g) => g.system.id === id) : null;
        if (group && countOf(group) > 0) return inUse(countOf(group));
        // A machine's record goes last, inside forget: a failed cleanup keeps it, so it is never orphaned (F4).
        if (stored?.kind === "ssh" && machines) await machines.forget(id, () => systems.remove(id));
        // MS56: on win32 machines is null (MS27), so an ssh record skips forget; lifting MS27 must route it through forget here too.
        else systems.remove(id);
        return json(200, { ok: true });
      } catch (e) { return failed(e); }
    },
  };
}
