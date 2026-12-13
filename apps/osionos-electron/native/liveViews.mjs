// The saved views of attached tables (columns shown, sort, filters), which the bridge keeps
// per account under /api/object-databases with a "liveviews:<database id>" key. Here they
// live in one JSON file of the install. Only that key family is served: the app's own
// object-database sync is a different caller of the same path and stays off in this edition,
// so the route is deliberately absent from the app's route list.
import fs from "node:fs";
import path from "node:path";
import { ApiError } from "./pageFiles.mjs";

const PREFIX = "liveviews:";
const KEY_MAX = 200;
// Bounded so a page in a loop cannot grow the file without end: 100 mounts of 100 tables each.
const ENTRY_MAX = 10000;

const json = (status, body) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const isViewsKey = (key) => typeof key === "string" && key.startsWith(PREFIX) && key.length <= KEY_MAX;

function read(file) {
  try {
    const saved = JSON.parse(fs.readFileSync(file, "utf8"));
    return new Map(Object.entries(saved).filter(([key, views]) => isViewsKey(key) && views && typeof views === "object"));
  } catch (e) {
    // An unreadable file costs the saved view settings, never the tables: they open on defaults.
    if (e.code !== "ENOENT") console.error("[files] saved views:", e.message);
    return new Map();
  }
}

// file: where the views are kept. readBody(request): the size-capped JSON body reader localApi uses.
export function liveViewRoutes({ file, readBody }) {
  let saved = null;
  const all = () => (saved ??= read(file));
  const write = () => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const scratch = `${file}.tmp`;
    fs.writeFileSync(scratch, JSON.stringify(Object.fromEntries(all())), { mode: 0o600 });
    fs.renameSync(scratch, file);
  };
  return {
    "GET /api/object-databases": (req, url) => {
      const key = url.searchParams.get("dbKey");
      const views = isViewsKey(key) ? all().get(key) : undefined;
      return json(200, { databases: views ? [{ dbKey: key, state: { views } }] : [] });
    },
    "POST /api/object-databases": async (req) => {
      const { dbKey, state } = await readBody(req);
      const views = state?.views;
      if (!isViewsKey(dbKey) || !views || typeof views !== "object" || Array.isArray(views)) {
        throw new ApiError(422, { error: "views_only", message: "This app keeps saved views of attached tables only." });
      }
      if (!all().has(dbKey) && all().size >= ENTRY_MAX) throw new ApiError(507, { error: "views_full", message: "Too many tables have saved views." });
      all().set(dbKey, views);
      write();
      return json(200, { ok: true });
    },
  };
}
