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

function send(res, status, body) {
  res.writeHead(status, { "Content-Type": "application/json" }).end(JSON.stringify(body));
}

function readJson(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on("data", (c) => {
      size += c.length;
      if (size > BODY_LIMIT) { reject(Object.assign(new Error("body too large"), { status: 413 })); req.destroy(); return; }
      chunks.push(c);
    });
    req.on("end", () => {
      const text = Buffer.concat(chunks).toString("utf8");
      try { resolve(text ? JSON.parse(text) : {}); } catch { reject(Object.assign(new Error("body is not JSON"), { status: 400 })); }
    });
    req.on("error", reject);
  });
}

// routerUrl: the router's loopback origin. key: the one per-install key the bridge presents
// and the router verifies. mounts(): the current attached databases [{id, engine, label}].
export function createDataFacade({ routerUrl, key, mounts }) {
  const forward = async (res, method, path, body) => {
    let upstream;
    try {
      upstream = await fetch(`${routerUrl}${path}`, {
        method, headers: { "Content-Type": "application/json", "X-Baas-Api-Key": key },
        body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(30000),
      });
    } catch {
      send(res, 503, { error: "engine_unavailable", message: "The local database router is not answering." });
      return;
    }
    res.writeHead(upstream.status, { "Content-Type": upstream.headers.get("content-type") || "application/json" });
    res.end(Buffer.from(await upstream.arrayBuffer()));
  };
  const listed = (m) => ({ id: m.id, name: m.label || m.id, engine: m.engine });
  const handlers = {
    mounts: (res) => send(res, 200, mounts().map(listed)),
    descriptor: (res, [id]) => {
      const m = mounts().find((x) => x.id === id);
      if (!m) return send(res, 404, { error: "not_found", message: "No such database." });
      return send(res, 200, { ...listed(m), location: "local" });
    },
    capabilities: (res) => forward(res, "GET", "/v1/capabilities"),
    schema: (res, [id]) => forward(res, "POST", "/data/v1/schema", { dbId: id }),
    query: async (res, [id, table], req) => {
      const { resource: _resource, ...operation } = await readJson(req);
      return forward(res, "POST", "/data/v1/query", { dbId: id, operation: { ...operation, resource: decodeURIComponent(table) } });
    },
    ddl: async (res, [id], req) => forward(res, "POST", "/data/v1/schema/ddl", { dbId: id, ddl: await readJson(req) }),
    graph: async (res, _m, req) => forward(res, "POST", "/data/v1/graph/overview", await readJson(req)),
    // ponytail: no automation store locally; an empty rule list, add one when automations ship locally.
    automationsGet: (res) => send(res, 200, { rules: [] }),
  };
  return async function handle(req, res, path) {
    if (!sameKey(presentedKey(req), key)) return send(res, 401, { error: "unauthorized", message: "A valid key is required." });
    const pathname = path.split("?")[0];
    for (const [method, pattern, name] of ROUTES) {
      const match = pattern.exec(pathname);
      if (match && req.method === method) {
        try { return await handlers[name](res, match.slice(1), req); } catch (error) {
          return send(res, error.status || 500, { error: "invalid_request", message: error.message });
        }
      }
    }
    return send(res, 404, { error: "not_found", message: "Not available on ASAP Local." });
  };
}
