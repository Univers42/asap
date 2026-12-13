// The files edition's database routes over the local data-plane router (groot F14 ruling D2/D3).
// localDatabases.mjs speaks the bridge's /query/v1 shapes (`/<dbId>/tables/<t>`, `/<dbId>/schema`,
// …); the router in its nano shape serves `/data/v1/*` with the db id in the body. This maps one
// onto the other and lists the owner's attached databases. No DSN ever leaves this process: the
// list carries ids, names and engines only.
const UUID = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";
const ROUTES = [
  ["GET", new RegExp("^/mounts$"), "mounts"],
  ["GET", new RegExp(`^/mounts/(${UUID})/descriptor$`), "descriptor"],
  ["GET", new RegExp("^/capabilities$"), "capabilities"],
  ["GET", new RegExp(`^/(${UUID})/schema$`), "schema"],
  ["POST", new RegExp(`^/(${UUID})/tables/([^/]+)$`), "query"],
  ["POST", new RegExp(`^/(${UUID})/schema/ddl$`), "ddl"],
  ["GET", new RegExp(`^/(${UUID})/changes$`), "changes"],
  ["POST", new RegExp("^/graph/overview$"), "graph"],
  ["GET", new RegExp(`^/(${UUID})/automations$`), "automationsGet"],
];

const json = (status, body) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

// The routing core for the files edition's /api/databases (localApi.mjs):
// (method, path, readBody) => Response. routerUrl: the router's loopback origin,
// or a function giving it (null while no router runs). key: what the router verifies.
// mounts(): the attached databases [{id, engine, label}].
export function createFacadeCore({ routerUrl, key, mounts }) {
  const origin = typeof routerUrl === "function" ? routerUrl : () => routerUrl;
  const forward = async (method, path, body) => {
    const base = origin();
    let upstream;
    try {
      if (!base) throw new Error("no router");
      upstream = await fetch(`${base}${path}`, {
        method, headers: { "Content-Type": "application/json", "X-Baas-Api-Key": key },
        body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(30000),
      });
    } catch {
      return json(503, { error: "engine_unavailable", message: "The local database router is not answering." });
    }
    return new Response(await upstream.arrayBuffer(), { status: upstream.status, headers: { "Content-Type": upstream.headers.get("content-type") || "application/json" } });
  };
  // The nano router's schema names the engine but not what it can do; the renderer branches on
  // `schema.capabilities` (row counts, windowed reads), so the engine's entry from
  // /v1/capabilities is added here. A router that does not answer leaves the schema as it came.
  const engineCapabilities = async (engine) => {
    const answer = await forward("GET", "/v1/capabilities");
    if (!answer.ok) return null;
    const { engines } = await answer.json();
    return (Array.isArray(engines) ? engines : []).find((e) => e.engine === engine)?.capabilities ?? null;
  };
  const schemaWithCapabilities = async (id) => {
    const answer = await forward("POST", "/data/v1/schema", { dbId: id });
    if (!answer.ok) return answer;
    const schema = await answer.json();
    if (schema.capabilities) return json(200, schema);
    return json(200, { ...schema, capabilities: await engineCapabilities(schema.engine) });
  };
  const listed = (m) => ({ id: m.id, name: m.label || m.id, engine: m.engine });
  const handlers = {
    mounts: () => json(200, mounts().map(listed)),
    descriptor: ([id]) => {
      const m = mounts().find((x) => x.id === id);
      return m ? json(200, { ...listed(m), location: "local" }) : json(404, { error: "not_found", message: "No such database." });
    },
    capabilities: () => forward("GET", "/v1/capabilities"),
    schema: ([id]) => schemaWithCapabilities(id),
    query: async ([id, table], readBody) => {
      const { resource: _resource, ...operation } = await readBody();
      return forward("POST", "/data/v1/query", { dbId: id, operation: { ...operation, resource: decodeURIComponent(table) } });
    },
    // A token that differs once the database file was written since the last ask (SQLite only;
    // the router refuses the op elsewhere). The page polls it to reload a table changed outside.
    changes: ([id]) => forward("POST", "/data/v1/query", { dbId: id, operation: { op: "changes" } }),
    ddl: async ([id], readBody) => forward("POST", "/data/v1/schema/ddl", { dbId: id, ddl: await readBody() }),
    graph: async (_m, readBody) => forward("POST", "/data/v1/graph/overview", await readBody()),
    // ponytail: no automation store locally; an empty rule list, add one when automations ship locally.
    automationsGet: () => json(200, { rules: [] }),
  };
  return async function serve(method, path, readBody) {
    const pathname = path.split("?")[0];
    for (const [verb, pattern, name] of ROUTES) {
      const match = pattern.exec(pathname);
      if (match && method === verb) {
        try {
          return await handlers[name](match.slice(1), readBody);
        } catch (error) {
          if (error.code === "KEYCHAIN_LOCKED") return json(503, { error: "locked", message: error.message });
          return json(error.status || 500, { error: "invalid_request", message: error.message });
        }
      }
    }
    return json(404, { error: "not_found", message: "Not available on ASAP Local." });
  };
}
