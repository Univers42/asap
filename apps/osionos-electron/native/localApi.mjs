// The files-only Local edition's /api (groot ADR 0092): the bridge's request and response
// shapes for pages, workspaces and the owner's session, answered from the workspace folders.
// It is a plain (Request) => Response function, mounted on app://osionos by the main process,
// so no port is opened. Every path not listed here answers 404 `not_served` (ADR 0092 table).
import { ApiError } from "./pageFiles.mjs";
import { databaseRoutes } from "./localDatabases.mjs";
import { systemRoutes } from "./localSystems.mjs";
import { aiRoutes } from "./localAi.mjs";
import { integrationRoutes } from "./integrations.mjs";
import { composioRoutes } from "./composio.mjs";
import { readBounded } from "./boundedRead.mjs";
import { localAppRoutes } from "./localApps.mjs";
import { liveViewRoutes } from "./liveViews.mjs";
import { graphAnswers, pageRow } from "./pageGraph.mjs";
import seal from "../desktop-seal.js";

const { LOCKED_MESSAGE } = seal;

const MAX_BODY = 32 * 1024 * 1024;
const json = (status, body) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const jsonText = (text) => new Response(text, { status: 200, headers: { "content-type": "application/json" } });

// Counts bytes as they arrive: a body with no content-length is refused at the limit, never
// buffered whole first.
async function bodyOf(request, max = MAX_BODY) {
  if (Number(request.headers.get("content-length") || 0) > max) throw new ApiError(413, { error: "too_large" });
  const text = await readBounded(request.body, max);
  if (text === null) throw new ApiError(413, { error: "too_large" });
  if (!text) return {};
  try { return JSON.parse(text); } catch { throw new ApiError(400, { error: "invalid_json" }); }
}

// The bridge's self-data answer (scripts/bridge-self-data.mjs): the allowlisted columns, newest
// first, at most ROW_LIMIT rows with `truncated` when more exist. Only the sources an owner has
// without a server exist here: their pages, to-dos and workspaces, and an empty list of the people
// they are connected with (one owner, nobody else). Any other answers as the bridge's unknown one.
const ROW_LIMIT = 200;
const workspaceRow = (w) => ({ workspace_id: w._id, role: w.role, permissions: w.permissions, id: w._id, name: w.name, slug: w.slug, created_at: w.createdAt, updated_at: w.updatedAt });
const SELF_SOURCES = {
  "my-pages": { columns: ["id", "title", "icon", "cover", "surface", "visibility", "database_id", "parent_page_id", "created_at", "updated_at", "archived_at"], rows: (r) => r.stores().flatMap((s) => s.list().map(pageRow)) },
  "my-tasks": { columns: ["page_id", "block_id", "workspace_id", "content", "checked", "due_at", "updated_at"], rows: (r) => r.stores().flatMap((s) => s.tasks()) },
  "my-workspaces": { columns: ["workspace_id", "role", "permissions", "id", "name", "slug", "created_at", "updated_at"], rows: (r) => r.list().map(workspaceRow) },
  "my-connections": { columns: ["id", "requester_id", "addressee_id", "status", "source", "created_at", "responded_at", "direction", "peer"], rows: () => [] },
};

function selfData(source, registry) {
  const known = Object.hasOwn(SELF_SOURCES, source) ? SELF_SOURCES[source] : null;
  if (!known) throw new ApiError(404, { error: "unknown_self_source", message: "This data source does not exist." });
  const rows = known.rows(registry).sort((a, b) => String(b.updated_at).localeCompare(String(a.updated_at)));
  return { ok: true, source, columns: known.columns, rows: rows.slice(0, ROW_LIMIT), truncated: rows.length > ROW_LIMIT };
}

// The bridge's GET /api/tasks (scripts/bridge-tasks.mjs): open tasks, soonest due first,
// undated last, at most 500, narrowed by ?due=overdue|today|week.
const HOUR = 3600 * 1000;
function openTasks(stores, due, now = Date.now()) {
  const before = { overdue: now, today: now + 24 * HOUR, week: now + 7 * 24 * HOUR }[due];
  const dueMs = (t) => (t.due_at ? Date.parse(t.due_at) : Infinity);
  return stores.flatMap((s) => s.tasks())
    .filter((t) => !t.checked && (before === undefined || (t.due_at !== null && (due === "overdue" ? dueMs(t) < before : dueMs(t) <= before))))
    .sort((a, b) => dueMs(a) - dueMs(b)).slice(0, 500)
    .map((t) => ({ pageId: t.page_id, blockId: t.block_id, workspaceId: t.workspace_id, content: t.content, checked: t.checked, dueAt: t.due_at }));
}

// "GET /api/pages/:id" → a regex over "GET /api/pages/<one segment>", one capture per parameter.
const patternOf = (route) => new RegExp(`^${route.replace(/:[^/]+/g, "([^/]+)")}$`);

// appsFiles { file, installedFile } + rules (the codec's address rules): the owner's own apps
// and installed map (localApps.mjs). Without both, /api/marketplace is not served. No hosted
// catalogue, publishing or workspace marketplace exists here (ruling apps-os AO13, AO23).
// databases + serve: the attached databases and the router facade (desktop-databases.js,
// dataFacade.mjs); absent where no router ships, and then /api/databases is not served.
// ai: { provider } from aiProvider.mjs (ADR 0094); absent, /api/ai/local/* is not served.
// integrations: integrations.mjs (connected apps); absent, /api/integrations/* is not served.
// composio: composio.mjs (the owner's Composio key); absent, /api/integrations/composio* is not served.
// systems: the store desktop-systems.js makes (Systems & data P1); served only beside databases.
// pagesToGraph: the bridge's graph builder, bundled with the codec; absent, /api/graph/* is not served.
// boards: localBoards.mjs (the whiteboard, kept in the workspace folders); absent, /api/whiteboard/* is not served.
// machines: the machine registry (machineRegistry.mjs); h6Machines needs it and stays off on Windows
// until a Windows-runner test passes against a loopback sshd (ruling machines-ssh MS27).
export function createLocalApi({ session, registry, databases = null, serve = null, ai = null, integrations = null, composio = null, systems = null, machines = null, pagesToGraph = null, boards = null, platform = process.platform, viewsFile = null, appsFiles = null, rules = null, whenReady = async () => {} }) {
  const withSystems = Boolean(databases && systems);
  const withMachines = Boolean(withSystems && machines && platform !== "win32");
  const graphOf = pagesToGraph ? graphAnswers(pagesToGraph) : null;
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
    // The whiteboard tokens end with the session that minted them (ruling embedded-brain-board EB18).
    "POST /api/auth/bridge/logout": (req) => {
      const authorization = req.headers.get("authorization");
      if (session.verify(authorization)) boards?.clear();
      session.logout(authorization);
      return new Response(null, { status: 204 });
    },
    "POST /api/auth/login": () => json(403, { error: "local_owner_only" }),
    "POST /api/auth/register": () => json(403, { error: "local_owner_only" }),
    "GET /api/capabilities": () => json(200, { capabilities: { recs: false, publish: false, mediaSign: false, h6Attach: Boolean(databases), appApprovals: false, aiLocal: Boolean(ai), ...(integrations ? { integrations: true } : {}), ...(composio ? { composio: true } : {}), ...(withSystems ? { h6Systems: true } : {}), ...(withMachines ? { h6Machines: true } : {}) } }),
  };

  const lockedRoutes = {
    ...(databases ? databaseRoutes({ databases, serve, readBody: bodyOf, systems: withSystems ? systems : null }) : {}),
    ...(withSystems ? systemRoutes({ systems, databases, machines: withMachines ? machines : null, readBody: bodyOf }) : {}),
  };
  const sealed = {
    ...lockedRoutes,
    ...(ai ? aiRoutes({ ...ai, readBody: bodyOf }) : {}),
    ...(integrations ? integrationRoutes({ integrations, readBody: bodyOf }) : {}),
    ...(composio ? composioRoutes({ composio, readBody: bodyOf }) : {}),
  };
  const signedIn = {
    "GET /api/workspaces": () => json(200, registry.list()),
    "POST /api/workspaces": async (req) => json(200, registry.create(await bodyOf(req))),
    "GET /api/favorites": () => json(200, { ok: true, pageIds: [] }),
    "GET /api/chat/unread": () => json(200, { ok: true, counts: {}, total: 0 }),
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
    "GET /api/tasks": (req, url) => json(200, { ok: true, tasks: openTasks(registry.stores(), url.searchParams.get("due") || "all") }),
    "GET /api/account/self-data/:source": (req, url, source) => json(200, selfData(source, registry)),
    "GET /api/pages/:id": (req, url, id) => json(200, withPage(id, (s) => s.get(id))),
    "PATCH /api/pages/:id": async (req, url, id) => { const body = await bodyOf(req); return json(200, withPage(id, (s) => s.patch(id, body))); },
    "DELETE /api/pages/:id": async (req, url, id) => {
      for (const store of registry.stores()) {
        try { return json(200, await store.remove(id)); } catch (e) { if (!(e instanceof ApiError && e.status === 404)) throw e; }
      }
      throw new ApiError(404, { error: "not_found" });
    },
    ...(graphOf ? {
      "GET /api/graph/pages": (req, url) => {
        const workspaceId = url.searchParams.get("workspaceId");
        return jsonText(graphOf(workspaceId ? [storeOf(workspaceId)] : registry.stores()));
      },
      // The account's graph. The records of attached databases are not in it yet: it answers the pages.
      "GET /api/graph/data": () => jsonText(graphOf(registry.stores())),
    } : {}),
    ...(boards ? { "POST /api/whiteboard/token": () => boards.tokenRoute() } : {}),
    ...sealed,
    ...(appsFiles && rules ? localAppRoutes({ ...appsFiles, readBody: bodyOf, rules }) : {}),
    ...(viewsFile ? liveViewRoutes({ file: viewsFile, readBody: bodyOf }) : {}),
  };
  const patterned = Object.keys(signedIn).filter((r) => r.includes("/:")).map((r) => [r, patternOf(r)]);

  function route(method, pathname) {
    const exact = `${method} ${pathname}`;
    if (open[exact]) return { handler: open[exact], needsSession: false, needsKeychain: false, blanketLock: false };
    if (signedIn[exact]) return { handler: signedIn[exact], needsSession: true, needsKeychain: Object.hasOwn(sealed, exact), blanketLock: Object.hasOwn(lockedRoutes, exact) };
    for (const [pattern, regex] of patterned) {
      const hit = regex.exec(exact);
      if (!hit) continue;
      try { return { handler: signedIn[pattern], needsSession: true, needsKeychain: Object.hasOwn(sealed, pattern), blanketLock: Object.hasOwn(lockedRoutes, pattern), params: hit.slice(1).map(decodeURIComponent) }; } catch { return null; }
    }
    return null;
  }

  async function localApi(request) {
    const url = new URL(request.url);
    const pathname = url.pathname.replace(/\/+$/, "") || "/";
    // The board routes are a table of their own, under the whiteboard token: the app session
    // opens none of them, and that token opens nothing above (EB18).
    const board = boards ? await boards.answer(request, url, pathname) : null;
    if (board) return board;
    const found = route(request.method, pathname);
    if (!found) return json(404, { error: "not_served" });
    if (found.needsSession && !session.verify(request.headers.get("authorization"))) return json(401, { error: "unauthorized" });
    try {
      if (found.needsKeychain) {
        const state = await whenReady();
        if (found.blanketLock && state?.locked) return json(503, { error: "locked", message: LOCKED_MESSAGE });
      }
      return await found.handler(request, url, ...(found.params ?? []));
    } catch (e) {
      if (e instanceof ApiError) return json(e.status, e.body);
      if (e?.message?.startsWith("path ") || e?.message?.startsWith("not a workspace path")) return json(400, { error: "bad_path" });
      console.error("[local-api]", request.method, url.pathname, e);
      return json(500, { error: "local_api_failed" });
    }
  }
  // The app holds the same list (osionos src/shared/api/localFilesRoutes.json). A test holds the
  // difference to the two saved-view routes (liveViews.mjs).
  localApi.routes = [...Object.keys(open), ...Object.keys(signedIn), ...(boards?.routes ?? [])];
  return localApi;
}
