// The files edition's /api/databases (groot F14 ruling D3): the bridge's request and response
// shapes for Settings → Databases and the live database views, answered from the owner's
// attached databases (desktop-databases.js) and the router facade (dataFacade.mjs). Mounts are
// per install, not per workspace, so ?workspaceId and ?plane are read as "all". No answer ever
// carries a DSN: the list is id, name and engine, and with a systems store (Systems & data P1)
// each row adds its system, app and reach, never its host.
import { ApiError } from "./pageFiles.mjs";
import { LOCAL_SYSTEM, placeMounts } from "./systemGroups.mjs";
import { readableSystems } from "./localSystems.mjs";

const json = (status, body) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

// databases: the store (list, find, attachDsn, detach, probe). serve(method, path, readBody):
// the facade core. readBody(request): the size-capped JSON body reader localApi uses.
// systems: the store desktop-systems.js makes, or null where Systems & data is not served.
export function databaseRoutes({ databases, serve, readBody, systems = null }) {
  const known = (id) => {
    if (!databases.find(id)) throw new ApiError(404, { error: "not_found", message: "No such database." });
  };
  const failed = (e) => {
    if (!e?.status) throw e;
    if (e.code === "KEYCHAIN_LOCKED") return json(503, { error: "locked", message: e.message });
    return json(e.status, { error: "database_attach_failed", message: e.message });
  };
  const viaFacade = (method, path) => (req) => serve(method, path, () => readBody(req));
  const rows = () => {
    if (!systems) return databases.list().map((m) => ({ id: m.id, name: m.label, engine: m.engine }));
    const mounts = databases.records();
    return placeMounts(mounts, readableSystems(systems)).map(({ system, app, reach }, i) =>
      ({ id: mounts[i].id, name: mounts[i].label, engine: mounts[i].engine, system, ...(app ? { app } : {}), reach }));
  };
  // The owner's pick must name a system that exists now; validMount checks its shape.
  const pickOf = ({ systemId }) => {
    if (!systems || systemId === undefined) return {};
    // A string only: find() compares String(id), so ["<stored id>"] would match (ruling systems-p1 S4).
    if (typeof systemId !== "string" || (systemId !== LOCAL_SYSTEM.id && !systems.find(systemId))) {
      throw Object.assign(new Error("No stored system has this id; pick This computer or a system from the list."), { status: 422 });
    }
    return { systemId };
  };
  return {
    "GET /api/databases": () => {
      try { return json(200, { databases: rows() }); } catch (e) { return failed(e); }
    },
    "POST /api/databases": async (req) => {
      const body = await readBody(req);
      try {
        const { mount } = await databases.attachDsn({ engine: body.engine, name: body.name, dsn: body.dsn, ...pickOf(body) });
        return json(201, { database: { id: mount.id, name: mount.label, engine: mount.engine } });
      } catch (e) { return failed(e); }
    },
    // No path is read from the body: the owner names the folder in the system dialog.
    "POST /api/databases/folder": async (req) => {
      const body = await readBody(req);
      try {
        const { attached, skipped } = await databases.attachFolder(pickOf(body));
        return json(200, { attached: attached.map((m) => ({ id: m.id, name: m.label, engine: m.engine })), skipped });
      } catch (e) { return failed(e); }
    },
    "DELETE /api/databases/:id": async (req, url, id) => {
      try { known(id); await databases.detach(id); } catch (e) { return failed(e); }
      return json(200, { ok: true });
    },
    "POST /api/databases/:id/test": async (req, url, id) => {
      try { known(id); return json(200, await databases.probe(id)); } catch (e) { return failed(e); }
    },
    // The desktop router runs no connection probe (server version, TLS posture): say so, so the
    // page stops asking on every table open and the console stays clean.
    "GET /api/databases/:id/probe": (req, url, id) => {
      try { known(id); return json(200, { available: false }); } catch (e) { return failed(e); }
    },
    "GET /api/databases/:id/descriptor": (req, url, id) => viaFacade("GET", `/mounts/${id}/descriptor`)(req),
    "GET /api/databases/:id/schema": (req, url, id) => viaFacade("GET", `/${id}/schema`)(req),
    "GET /api/databases/:id/changes": (req, url, id) => viaFacade("GET", `/${id}/changes`)(req),
    "POST /api/databases/:id/schema/ddl": (req, url, id) => viaFacade("POST", `/${id}/schema/ddl`)(req),
    "POST /api/databases/:id/tables/:table": (req, url, id, table) => viaFacade("POST", `/${id}/tables/${encodeURIComponent(table)}`)(req),
    "GET /api/databases/:id/automations": (req, url, id) => viaFacade("GET", `/${id}/automations`)(req),
  };
}
