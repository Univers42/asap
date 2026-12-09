// ===========================================================================
// osionos NATIVE edition: the /query/v1 facade over the local data-plane router
// (groot ADR 0091 L17–L20).
//
// The bridge talks to hosted grobase's TS query-router (`/query/v1/<dbId>/tables/<t>`,
// `/<dbId>/schema`, …) and reads its mount list from a tenant-mounts URL. Locally the
// dialer is the Rust router in its nano shape, which serves `/data/v1/*` with the db id
// in the body. This maps one onto the other and serves the mount list from the owner's
// attached databases. No DSN ever leaves this process: the list carries ids, names
// and engines only.
// ===========================================================================
import { timingSafeEqual } from "node:crypto";

const UUID = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";
const ROUTES = [
  ["GET", new RegExp("^/mounts$"), "mounts"],
  ["GET", new RegExp(`^/mounts/(${UUID})/descriptor$`), "descriptor"],
  ["GET", new RegExp("^/capabilities$"), "capabilities"],
  ["GET", new RegExp(`^/(${UUID})/schema$`), "schema"],
  ["POST", new RegExp(`^/(${UUID})/tables/([^/]+)$`), "query"],
  ["POST", new RegExp(`^/(${UUID})/schema/ddl$`), "ddl"],
  ["POST", new RegExp("^/graph/overview$"), "graph"],
  ["GET", new RegExp(`^/(${UUID})/automations$`), "automationsGet"],
];
const BODY_LIMIT = 1024 * 1024;

function sameKey(presented, key) {
  const a = Buffer.from(String(presented ?? ""));
  const b = Buffer.from(key);
  return a.length === b.length && timingSafeEqual(a, b);
}

function presentedKey(req) {
  const bearer = /^Bearer\s+(.+)$/i.exec(String(req.headers.authorization ?? ""));
  return req.headers["x-baas-api-key"] ?? bearer?.[1];
}

const json = (status, body) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
const fail = (status, message) => Object.assign(new Error(message), { status });

function readJson(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on("data", (c) => {
      size += c.length;
      if (size > BODY_LIMIT) { reject(fail(413, "body too large")); req.destroy(); return; }
      chunks.push(c);
    });
    req.on("end", () => {
      const text = Buffer.concat(chunks).toString("utf8");
      try { resolve(text ? JSON.parse(text) : {}); } catch { reject(fail(400, "body is not JSON")); }
    });
    req.on("error", reject);
  });
}

// The routing core, shared by the ADR 0091 HTTP facade and the files edition's /api/databases
// (localApi.mjs): (method, path, readBody) => Response. routerUrl: the router's loopback origin,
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
  const listed = (m) => ({ id: m.id, name: m.label || m.id, engine: m.engine });
  const handlers = {
    mounts: () => json(200, mounts().map(listed)),
    descriptor: ([id]) => {
      const m = mounts().find((x) => x.id === id);
      return m ? json(200, { ...listed(m), location: "local" }) : json(404, { error: "not_found", message: "No such database." });
    },
    capabilities: () => forward("GET", "/v1/capabilities"),
    schema: ([id]) => forward("POST", "/data/v1/schema", { dbId: id }),
    query: async ([id, table], readBody) => {
      const { resource: _resource, ...operation } = await readBody();
      return forward("POST", "/data/v1/query", { dbId: id, operation: { ...operation, resource: decodeURIComponent(table) } });
    },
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
        try { return await handlers[name](match.slice(1), readBody); } catch (error) {
          return json(error.status || 500, { error: "invalid_request", message: error.message });
        }
      }
    }
    return json(404, { error: "not_found", message: "Not available on ASAP Local." });
  };
}

// The /query/v1 HTTP facade the ADR 0091 bridge calls through restProxy: the key, then the core.
export function createDataFacade({ routerUrl, key, mounts }) {
  const serve = createFacadeCore({ routerUrl, key, mounts });
  return async function handle(req, res, path) {
    const answer = sameKey(presentedKey(req), key)
      ? await serve(req.method, path, () => readJson(req))
      : json(401, { error: "unauthorized", message: "A valid key is required." });
    res.writeHead(answer.status, { "Content-Type": answer.headers.get("content-type") });
    res.end(Buffer.from(await answer.arrayBuffer()));
  };
}
