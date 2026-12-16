// The whiteboard in the files edition: hydrawn's v1 board routes (osionos
// scripts/bridge-whiteboard.mjs speaks them over Mongo), answered here from each workspace's
// own folder (boardFiles.mjs), so the board the app draws in its page needs no service.
//
//   POST /api/whiteboard/token                  app session → whiteboard token (localApi.mjs gates it)
//   GET|POST /api/whiteboard/v1/boards          list (no scenes) | create
//   GET|PUT|DELETE /api/whiteboard/v1/boards/:slug
//   GET|PUT /api/whiteboard/v1/boards/:slug/thumbnail
//
// The v1 routes take the whiteboard token and nothing else, and the token opens nothing else:
// what the drawing library holds can open boards, never pages (ruling embedded-brain-board EB18).
// A board lives in one workspace, named by `?workspaceId=` on every call. Without it a board is
// looked for in every workspace, and one found in two is refused instead of guessed (EB17).
// A folder opened from this computer (ADR 0100) keeps no boards yet (EB16).
import { randomBytes } from "node:crypto";
import { openBoards } from "./boardFiles.mjs";
import { readBoundedBytes } from "./boundedRead.mjs";

const V1 = "/api/whiteboard/v1/boards";
const BOARD_PATH = /^\/api\/whiteboard\/v1\/boards(?:\/([^/]+)(\/thumbnail)?)?$/;
const TOKEN_PREFIX = "asap_wb";
const TOKEN_TTL_S = 300;
const SLUG_LENGTH = 12;
const CREATE_BODY_BYTES = 4096;
// The bridge's buckets (bridge-whiteboard.mjs): autosave is one save per 800 ms of drawing, the
// token is asked once per five minutes per open board. One owner, so one bucket of each.
const BUCKETS = { any: { capacity: 120, refillPerSec: 2 }, put: { capacity: 30, refillPerSec: 0.5 }, token: { capacity: 30, refillPerSec: 0.2 } };

const HEADERS = { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" };
const answer = (status, body, extra = {}) => new Response(JSON.stringify(body), { status, headers: { ...HEADERS, ...extra } });
const empty = () => new Response(null, { status: 204, headers: { "cache-control": "no-store" } });

// Seconds to wait when the bucket is empty, 0 when the call may go.
function bucketOf({ capacity, refillPerSec }, now) {
  let level = capacity;
  let at = now();
  return () => {
    const time = now();
    level = Math.min(capacity, level + ((time - at) / 1000) * refillPerSec);
    at = time;
    if (level < 1) return Math.ceil((1 - level) / refillPerSec);
    level -= 1;
    return 0;
  };
}

export function mintSlug() {
  let slug = "";
  while (slug.length < SLUG_LENGTH) slug += randomBytes(16).toString("base64url").toLowerCase().replaceAll(/[^a-z0-9]/g, "");
  return slug.slice(0, SLUG_LENGTH);
}

// registry: localWorkspaces.mjs. contract: the app's board contract, bundled with the codec.
export function createLocalBoards({ registry, contract, now = Date.now }) {
  const fail = contract.refusal;
  const buckets = Object.fromEntries(Object.entries(BUCKETS).map(([name, shape]) => [name, bucketOf(shape, now)]));
  function take(name) {
    const retryAfterSec = buckets[name]();
    if (retryAfterSec > 0) throw Object.assign(fail(429, "rate_limited", "Too many whiteboard requests; try again shortly."), { retryAfterSec });
  }

  // token → expiry (ms). In memory only: a restart or a sign-out ends them all. The token bucket
  // bounds how many are alive at once (30 + 0.2/s over five minutes: 90).
  const tokens = new Map();
  function mint() {
    take("token");
    for (const [token, expiresAt] of tokens) if (expiresAt <= now()) tokens.delete(token);
    const exp = Math.floor(now() / 1000) + TOKEN_TTL_S;
    const token = `${TOKEN_PREFIX}.${randomBytes(32).toString("base64url")}`;
    tokens.set(token, exp * 1000);
    return { ok: true, token, exp };
  }
  function verify(authorization) {
    const expiresAt = tokens.get(String(authorization ?? "").replace(/^Bearer\s+/i, ""));
    return expiresAt !== undefined && expiresAt > now();
  }

  const opened = new Map();
  // One store per workspace, opened on its first board call; its leftover temps go first (EB15).
  function storeOf(workspace) {
    let ready = opened.get(workspace._id);
    if (!ready) {
      const boards = openBoards({ root: workspace.settings.localFolder, contract, clock: () => new Date(now()) });
      ready = boards.sweep().then(() => boards);
      opened.set(workspace._id, ready);
      ready.catch(() => opened.delete(workspace._id));
    }
    return ready;
  }
  const own = () => registry.list().filter((w) => !w.settings.external);
  function named(workspaceId) {
    const workspace = registry.list().find((w) => w._id === workspaceId);
    if (!workspace || workspace.settings.missing) throw fail(404, "workspace_not_found", "No such workspace.");
    if (workspace.settings.external) throw fail(403, "boards_not_here", "A folder opened from this computer keeps no whiteboards yet.");
    return workspace;
  }
  async function holderOf(slug, workspaceId) {
    if (workspaceId) return named(workspaceId);
    const holders = [];
    for (const workspace of own()) if (await (await storeOf(workspace)).has(slug)) holders.push(workspace);
    if (holders.length > 1) throw fail(409, "ambiguous_board", "This board is in more than one workspace; open it from its page.");
    if (holders.length === 0) throw fail(404, "not_found", "No such board.");
    return holders[0];
  }
  async function requireBoard(boards, slug) {
    const row = await boards.read(slug);
    if (!row || row.deleted_at) throw fail(404, "not_found", "No such board.");
    return row;
  }
  async function bodyOf(request, max) {
    const tooLarge = () => fail(413, "payload_too_large", "That is more than a board may hold.");
    if (Number(request.headers.get("content-length") || 0) > max) throw tooLarge();
    const bytes = await readBoundedBytes(request.body, max);
    if (bytes === null) throw tooLarge();
    return bytes;
  }
  const withSlugLock = contract.keyedLock();
  const boardOf = (row, withTombstones) => ({ ...contract.summaryOf(row), scene: contract.shownScene(row.scene, withTombstones) });
  const etagOf = (row) => ({ etag: `"${row.rev}"` });

  async function list({ url, workspaceId }) {
    const { limit, offset } = contract.pageOf(url.searchParams);
    const rows = [];
    for (const workspace of workspaceId ? [named(workspaceId)] : own()) {
      for (const row of await (await storeOf(workspace)).live()) rows.push({ ...contract.summaryOf(row), workspaceId: workspace._id });
    }
    rows.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    const page = rows.slice(offset, offset + limit);
    const next = offset + page.length;
    return answer(200, { boards: page, nextCursor: page.length > 0 && next < rows.length ? String(next) : null });
  }

  // A slug the page sent is the one it minted for an inline block, which opens the board before
  // it exists; its first save creates it here, and creating it twice answers the first.
  async function create({ request, workspaceId }) {
    let body;
    try { body = JSON.parse((await bodyOf(request, CREATE_BODY_BYTES)).toString("utf8")); } catch (error) {
      if (error?.status) throw error;
      throw fail(400, "bad_request", "The board must be JSON.");
    }
    const title = contract.titleOf(body?.title);
    const requested = contract.requestedSlug(body?.slug);
    if (!workspaceId) throw fail(400, "workspace_required", "A new board needs the workspace it belongs to.");
    const workspace = named(workspaceId);
    const boards = await storeOf(workspace);
    const slug = requested ?? mintSlug();
    return withSlugLock(`${workspace._id}:${slug}`, async () => {
      const existing = await boards.read(slug);
      if (existing?.deleted_at) throw fail(409, "board_deleted", "That board was deleted.");
      if (existing) return answer(200, contract.summaryOf(existing));
      if ((await boards.live()).length >= contract.MAX_BOARDS) throw fail(403, "board_limit", `A workspace keeps at most ${contract.MAX_BOARDS} boards.`);
      return answer(201, contract.summaryOf(await boards.create(slug, title)));
    });
  }

  async function read({ url, slug, workspaceId }) {
    const row = await requireBoard(await storeOf(await holderOf(slug, workspaceId)), slug);
    return answer(200, boardOf(row, url.searchParams.get("include") === "tombstones"), etagOf(row));
  }

  // The read, the rev check and the write are one step per board (EB22): of two saves made
  // against one rev, the second finds the rev moved.
  async function replace({ request, url, slug, workspaceId }) {
    take("put");
    const rev = contract.expectedRev(request.headers.get("if-match"));
    const { scene, title } = contract.parseScene((await bodyOf(request, contract.MAX_SCENE_BYTES)).toString("utf8"));
    const workspace = await holderOf(slug, workspaceId);
    const boards = await storeOf(workspace);
    return withSlugLock(`${workspace._id}:${slug}`, async () => {
      const row = await requireBoard(boards, slug);
      if (row.rev !== rev) throw fail(409, "conflict", "The board changed since it was read.");
      contract.refuseShrink(row.entry_count, scene.elements.length, url.searchParams.get("force") === "1");
      const saved = await boards.replace(row, { scene, ...contract.sceneColumns(scene), rev: rev + 1, ...(title ? { title } : {}) });
      return answer(200, boardOf(saved, true), etagOf(saved));
    });
  }

  // Soft (EB24): the file stays, marked, so a slug is never drawn under twice.
  async function remove({ slug, workspaceId }) {
    const workspace = await holderOf(slug, workspaceId);
    const boards = await storeOf(workspace);
    return withSlugLock(`${workspace._id}:${slug}`, async () => {
      await boards.replace(await requireBoard(boards, slug), { deleted_at: new Date(now()).toISOString() });
      return empty();
    });
  }

  async function putThumbnail({ request, slug, workspaceId }) {
    const notPng = () => fail(415, "unsupported_media_type", "A thumbnail is a PNG.");
    if (!String(request.headers.get("content-type") ?? "").startsWith("image/png")) throw notPng();
    const png = await bodyOf(request, contract.MAX_THUMBNAIL_BYTES);
    if (!contract.isPng(png)) throw notPng();
    const boards = await storeOf(await holderOf(slug, workspaceId));
    await requireBoard(boards, slug);
    await boards.putThumbnail(slug, png);
    return empty();
  }

  async function readThumbnail({ slug, workspaceId }) {
    const boards = await storeOf(await holderOf(slug, workspaceId));
    await requireBoard(boards, slug);
    const png = await boards.readThumbnail(slug);
    if (!png) throw fail(404, "not_found", "This board has no picture yet.");
    return new Response(png, { status: 200, headers: { "content-type": "image/png", "content-length": String(png.length), "cache-control": "no-store", "x-content-type-options": "nosniff" } });
  }

  const table = {
    [`GET ${V1}`]: list, [`POST ${V1}`]: create,
    [`GET ${V1}/:slug`]: read, [`PUT ${V1}/:slug`]: replace, [`DELETE ${V1}/:slug`]: remove,
    [`GET ${V1}/:slug/thumbnail`]: readThumbnail, [`PUT ${V1}/:slug/thumbnail`]: putThumbnail,
  };

  function refused(error) {
    const isPath = !error?.status && (error?.message?.startsWith("path ") || error?.message?.startsWith("not a workspace path"));
    if (isPath) return answer(400, { error: { code: "bad_path", message: "This workspace's whiteboards folder cannot be used: it is a link or leaves the workspace." } });
    if (!error?.status) {
      console.error("[local-boards]", error);
      return answer(500, { error: { code: "request_failed", message: "Whiteboard storage is unavailable." } });
    }
    return answer(error.status, { error: { code: error.code, message: error.message } }, Number.isFinite(error.retryAfterSec) ? { "retry-after": String(error.retryAfterSec) } : {});
  }

  return {
    routes: Object.keys(table),
    tokenRoute() {
      try { return answer(200, mint()); } catch (error) {
        if (!error?.status) throw error;
        return answer(error.status, { ok: false, message: error.message }, { "retry-after": String(error.retryAfterSec) });
      }
    },
    clear: () => tokens.clear(),
    // The Response of a board route, or null when the path and method name none.
    async answer(request, url, pathname) {
      const hit = BOARD_PATH.exec(pathname);
      const handler = hit ? table[`${request.method} ${V1}${hit[1] ? "/:slug" : ""}${hit[2] ?? ""}`] : null;
      if (!handler) return null;
      try {
        if (!verify(request.headers.get("authorization"))) throw fail(401, "unauthorized", "The whiteboard token is missing or has expired.");
        take("any");
        let slug;
        try { slug = hit[1] === undefined ? undefined : decodeURIComponent(hit[1]); } catch { slug = ""; }
        if (slug !== undefined && !contract.SLUG.test(slug)) throw fail(400, "bad_slug", "That is not a board slug.");
        return await handler({ request, url, slug, workspaceId: url.searchParams.get("workspaceId") });
      } catch (error) { return refused(error); }
    },
  };
}
