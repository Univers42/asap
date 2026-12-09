// The files edition's /api/databases (groot F14 ruling D3): the bridge's request and response
// shapes for Settings → Databases and the live database views, answered from the owner's
// attached databases (desktop-databases.js) and the router facade (dataFacade.mjs). Mounts are
// per install, not per workspace, so ?workspaceId and ?plane are read as "all". No answer ever
// carries a DSN: the list is id, name and engine.
import { ApiError } from "./pageFiles.mjs";

const json = (status, body) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

// databases: the store (list, find, attachDsn, detach, probe). serve(method, path, readBody):
// the facade core. readBody(request): the size-capped JSON body reader localApi uses.
export function databaseRoutes({ databases, serve, readBody }) {
  const known = (id) => {
    if (!databases.find(id)) throw new ApiError(404, { error: "not_found", message: "No such database." });
  };
  const failed = (e) => {
    if (!e?.status) throw e;
    return json(e.status, { error: "database_attach_failed", message: e.message });
  };
  const viaFacade = (method, path) => (req) => serve(method, path, () => readBody(req));
  return {
    "GET /api/databases": () => json(200, { databases: databases.list().map((m) => ({ id: m.id, name: m.label, engine: m.engine })) }),
    "POST /api/databases": async (req) => {
      const body = await readBody(req);
      try {
        const { mount } = await databases.attachDsn({ engine: body.engine, name: body.name, dsn: body.dsn });
        return json(201, { database: { id: mount.id, name: mount.label, engine: mount.engine } });
      } catch (e) { return failed(e); }
    },
    "DELETE /api/databases/:id": async (req, url, id) => {
      known(id);
      try { await databases.detach(id); } catch (e) { return failed(e); }
      return json(200, { ok: true });
    },
    "POST /api/databases/:id/test": async (req, url, id) => {
      known(id);
      try { return json(200, await databases.probe(id)); } catch (e) { return failed(e); }
    },
    "GET /api/databases/:id/descriptor": (req, url, id) => viaFacade("GET", `/mounts/${id}/descriptor`)(req),
    "GET /api/databases/:id/schema": (req, url, id) => viaFacade("GET", `/${id}/schema`)(req),
    "POST /api/databases/:id/schema/ddl": (req, url, id) => viaFacade("POST", `/${id}/schema/ddl`)(req),
    "POST /api/databases/:id/tables/:table": (req, url, id, table) => viaFacade("POST", `/${id}/tables/${encodeURIComponent(table)}`)(req),
    "GET /api/databases/:id/automations": (req, url, id) => viaFacade("GET", `/${id}/automations`)(req),
  };
}
