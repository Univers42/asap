// The files-only Local edition's /api (groot ADR 0092): the bridge's request and response
// shapes for pages, workspaces and the owner's session, answered from the workspace folders.
// It is a plain (Request) => Response function, mounted on app://osionos by the main process,
// so no port is opened. Every path not listed here answers 404 `not_served` (ADR 0092 table).
import { ApiError } from "./pageFiles.mjs";

const MAX_BODY = 32 * 1024 * 1024;
const json = (status, body) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

async function bodyOf(request) {
  if (Number(request.headers.get("content-length") || 0) > MAX_BODY) throw new ApiError(413, { error: "too_large" });
  const text = await request.text();
  if (text.length > MAX_BODY) throw new ApiError(413, { error: "too_large" });
  if (!text) return {};
  try { return JSON.parse(text); } catch { throw new ApiError(400, { error: "invalid_json" }); }
}

export function createLocalApi({ session, registry }) {
  function storeOf(workspaceId) {
    const store = registry.store(String(workspaceId ?? ""));
    if (!store) throw new ApiError(404, { error: "workspace_not_found" });
    return store;
  }

  // A page id names no workspace, so each (few) workspace is asked in turn.
  function withPage(id, act) {
    for (const store of registry.stores()) {
      try { return act(store); } catch (e) { if (!(e instanceof ApiError && e.status === 404 && e.body?.error === "not_found")) throw e; }
    }
    throw new ApiError(404, { error: "not_found" });
  }

  const open = {
    "POST /api/auth/bridge/consume": async (req) => {
      const result = session.consume((await bodyOf(req)).token);
      return result ? json(200, result) : json(401, { error: "bridge_token_invalid" });
    },
    "POST /api/auth/bridge/refresh": async (req) => {
      const result = session.refresh((await bodyOf(req)).refreshToken);
      return result.error ? json(401, { code: result.error }) : json(200, result);
    },
    "POST /api/auth/bridge/logout": (req) => { session.logout(req.headers.get("authorization")); return new Response(null, { status: 204 }); },
    "POST /api/auth/login": () => json(403, { error: "local_owner_only" }),
    "POST /api/auth/register": () => json(403, { error: "local_owner_only" }),
    "GET /api/capabilities": () => json(200, { capabilities: { recs: false, publish: false, mediaSign: false } }),
  };

  const signedIn = {
    "GET /api/workspaces": () => json(200, registry.list()),
    "POST /api/workspaces": async (req) => json(200, registry.create(await bodyOf(req))),
    "GET /api/favorites": () => json(200, { pageIds: [] }),
    "GET /api/chat/unread": () => json(200, { counts: {} }),
    "GET /api/pages/all": (req, url) => json(200, storeOf(url.searchParams.get("workspaceId")).list()),
    "GET /api/pages/search": (req, url) => {
      const limit = Math.min(Math.max(Number(url.searchParams.get("limit")) || 12, 1), 50);
      return json(200, storeOf(url.searchParams.get("workspaceId")).search(url.searchParams.get("q"), limit));
    },
    "POST /api/pages": async (req) => {
      const body = await bodyOf(req);
      const { status, page } = storeOf(body.workspaceId).create(body);
      return json(status, page);
    },
    "GET /api/pages/:id": (req, url, id) => json(200, withPage(id, (s) => s.get(id))),
    "PATCH /api/pages/:id": async (req, url, id) => { const body = await bodyOf(req); return json(200, withPage(id, (s) => s.patch(id, body))); },
    "DELETE /api/pages/:id": async (req, url, id) => {
      for (const store of registry.stores()) {
        try { return json(200, await store.remove(id)); } catch (e) { if (!(e instanceof ApiError && e.status === 404)) throw e; }
      }
      throw new ApiError(404, { error: "not_found" });
    },
  };

  function route(method, pathname) {
    const exact = `${method} ${pathname}`;
    if (open[exact]) return { handler: open[exact], needsSession: false };
    if (signedIn[exact]) return { handler: signedIn[exact], needsSession: true };
    const page = /^\/api\/pages\/([^/]+)$/.exec(pathname);
    if (page && signedIn[`${method} /api/pages/:id`]) return { handler: signedIn[`${method} /api/pages/:id`], needsSession: true, id: decodeURIComponent(page[1]) };
    return null;
  }

  async function localApi(request) {
    const url = new URL(request.url);
    const found = route(request.method, url.pathname.replace(/\/+$/, "") || "/");
    if (!found) return json(404, { error: "not_served" });
    if (found.needsSession && !session.verify(request.headers.get("authorization"))) return json(401, { error: "unauthorized" });
    try {
      return await found.handler(request, url, found.id);
    } catch (e) {
      if (e instanceof ApiError) return json(e.status, e.body);
      if (e?.message?.startsWith("path ") || e?.message?.startsWith("not a workspace path")) return json(400, { error: "bad_path" });
      console.error("[local-api]", request.method, url.pathname, e);
      return json(500, { error: "local_api_failed" });
    }
  }
  // The app holds the same list (osionos src/shared/api/localFilesRoutes.json); a test keeps them equal.
  localApi.routes = [...Object.keys(open), ...Object.keys(signedIn)];
  return localApi;
}
