// The files edition's /api/systems (Systems & data P1, DESIGN §5 "Local API (additive)"): the
// cards of Settings → Systems & data, derived from the attached databases and the systems the
// owner named (desktop-systems.js). A system answers id, label and kind, never its host (F10).
// Only stored systems can be removed; a derived server or Unsorted goes when its databases do.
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
// readBody(request): the size-capped JSON body reader localApi uses.
export function systemRoutes({ systems, databases, readBody }) {
  // A store refusal may name its own error (a machine add's busy, unreachable, routes_disagree,
  // system_exists) and carry route-name details; otherwise the status decides.
  const failed = (e) => {
    if (!e?.status) throw e;
    return json(e.status, { error: e.error ?? ERRORS[e.status] ?? "system_refused", message: e.message, ...(e.details ? { details: e.details } : {}) });
  };
  const groups = () => groupMounts(databases.records(), systems.records());
  return {
    "GET /api/systems": () => {
      try {
        return json(200, { systems: groups().map((g) => ({ ...g.system, databases: countOf(g) })) });
      } catch (e) { return failed(e); }
    },
    "POST /api/systems": async (req) => {
      const body = await readBody(req);
      try {
        const { id, label, kind } = await systems.add(body);
        return json(201, { system: { id, label, kind } });
      } catch (e) { return failed(e); }
    },
    "DELETE /api/systems/:id": (req, url, id) => {
      try {
        const group = id !== LOCAL_SYSTEM.id && systems.find(id) ? groups().find((g) => g.system.id === id) : null;
        if (group && countOf(group) > 0) return inUse(countOf(group));
        systems.remove(id);
        return json(200, { ok: true });
      } catch (e) { return failed(e); }
    },
  };
}
