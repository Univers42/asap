// The owner's own apps and installed map in the files edition (Apps OS S1, ruling AO13, AO15,
// AO23): two JSON files of the install, served as the bridge's marketplace routes. Every
// address rule is the bridge's own (bridge-custom-app-rules.mjs, bundled in the codec) called
// with { allowLocal: true }, so this file holds no second copy of it: only the storage, the
// identifier and the keys a device's own row never takes from a request.
import { randomUUID } from "node:crypto";
import { ApiError } from "./pageFiles.mjs";
import { readJson, writeJson } from "./jsonStore.mjs";

// Caveat: every request reads and every write rewrites the whole apps file, so this bounds the
// cost of one call, not what a person may want. Measured 2026-12-16 (Linux, two-address rows):
// 500 apps list in 3.5 ms and write in 2.2 ms p95; 5 000 list in 30 ms, past the 20 ms an
// interaction may take. A larger catalogue needs one file per app and an index, not a bigger number.
const DEFAULT_MAX_APPS = 500;
const APP_BODY_MAX = 64 * 1024;
const INSTALLED_BODY_MAX = 64 * 1024;
const TITLE_MAX = 200;
const KEY_MAX = 100;
const LOCAL = Object.freeze({ allowLocal: true });
const STORE = "apps";
// identifier is this file's to set; published and visibility have no meaning for one owner.
const NEVER_FROM_A_REQUEST = new Set(["identifier", "published", "visibility"]);

const isObject = (x) => x !== null && typeof x === "object" && !Array.isArray(x);
const json = (body, status = 200) => Response.json(body, { status });
const valueOf = (properties, key) => properties.find((p) => p.key === key)?.value;
const isProperty = (p) => isObject(p) && typeof p.key === "string" && p.key !== "" && p.key.length <= KEY_MAX;

const isInstalledMap = (data) => isObject(data)
  && Object.entries(data).every(([id, entry]) => /^[a-zA-Z0-9._:-]{1,200}$/.test(id) && isObject(entry));
const isRows = (rows) => Array.isArray(rows)
  && rows.every((row) => isObject(row) && typeof row._id === "string" && Array.isArray(row.properties) && row.properties.every(isProperty));

function titleOf(input) {
  const title = typeof input === "string" ? input.trim() : "";
  if (!title || title.length > TITLE_MAX) throw new ApiError(400, { error: "invalid_title" });
  return title;
}

// The shared write policy on one row: it validates and normalises every address, holds
// launchUrl equal to the first listed one, and re-imposes custom, launchKind and localOnly.
function written(rules, id, stored, incoming) {
  const result = rules.customAppWrite(stored, { properties: incoming.filter((p) => !NEVER_FROM_A_REQUEST.has(p.key)) }, LOCAL);
  if (!result.ok) throw new ApiError(400, { error: "invalid_address", message: result.message });
  return [...result.patch.properties, { key: "identifier", label: "Identifier", type: "text", value: id }];
}

function createApp(rules, body) {
  if (!isObject(body) || body.custom !== true) throw new ApiError(400, { error: "custom_required" });
  const title = titleOf(body.title);
  const first = body.launchUrl ?? (Array.isArray(body.endpoints) ? body.endpoints[0]?.url : undefined);
  const launch = rules.normalizeAppAddress(first, LOCAL);
  if (!launch.ok) throw new ApiError(400, { error: "invalid_address", message: launch.message });
  const _id = randomUUID();
  const seed = { properties: [{ key: "custom", value: true }, { key: "launchUrl", value: launch.url }] };
  // No list given, none stored: the app derives it from launchUrl when it reads the row (AO14).
  const incoming = body.endpoints === undefined ? [] : [{ key: "endpoints", value: body.endpoints }];
  const now = new Date().toISOString();
  return { _id, title, icon: null, properties: written(rules, _id, seed, incoming), createdAt: now, updatedAt: now };
}

function patchApp(rules, row, body) {
  if (!isObject(body)) throw new ApiError(400, { error: "invalid_patch" });
  const { title = row.title, icon = row.icon, properties = row.properties } = body;
  if (icon !== null && typeof icon !== "string") throw new ApiError(400, { error: "invalid_icon" });
  if (!Array.isArray(properties) || !properties.every(isProperty)) throw new ApiError(400, { error: "invalid_properties" });
  return { ...row, title: titleOf(title), icon, properties: written(rules, row._id, row, properties), updatedAt: new Date().toISOString() };
}

function findApp(rows, id) {
  const row = rows.find((item) => item._id === id);
  if (!row) throw new ApiError(404, { error: "not_found" });
  return row;
}

// The rows as the health checks read them (desktop-app-health.js): the same file, the same shape rule.
export const readLocalApps = (file) => readJson(file, { isValid: isRows, empty: [], name: STORE });

// The app's own address readers over one row (the codec's readEndpoints, healthUrl and
// classOfResolvedAddress), so main never parses an address by a rule of its own. Every row
// here is the owner's own, hence allowLocal (AO15).
export function appAddressReader(rules) {
  return {
    endpointsOf: (row) => rules.readEndpoints(valueOf(row.properties, "endpoints"), String(valueOf(row.properties, "launchUrl") ?? ""), LOCAL),
    targetOf: (endpoint) => rules.healthUrl(endpoint) ?? endpoint.url,
    classOf: (address) => rules.classOfResolvedAddress(address),
  };
}

// file, installedFile: where the rows and the installed map are kept. readBody(request, max):
// the size-capped JSON body reader localApi uses. rules: the codec's normalizeAppAddress,
// customAppWrite and appAddressChanged. Publishing and workspace paths are deliberately absent.
export function localAppRoutes({ file, installedFile, readBody, rules, maxApps = DEFAULT_MAX_APPS, onWritten = null }) {
  // onWritten({ row, change }): "created", "edited", "address" (an address or health path moved)
  // or "removed", after the file is written. A listener that throws never fails the request.
  const tell = (row, change) => {
    try { onWritten?.({ row, change }); } catch (e) { console.error("[files] apps listener:", e?.message ?? e); }
  };
  const apps = () => readLocalApps(file);
  const installed = () => readJson(installedFile, { isValid: isInstalledMap, empty: {}, name: STORE });
  const write = (target, data) => writeJson(target, data, { name: STORE });
  // Each handler reads the file after awaiting the body and writes before it yields again, so
  // two requests in flight cannot overwrite each other's row.
  return {
    "GET /api/marketplace/apps": () => json(apps()),
    "GET /api/marketplace/apps/:id": (_req, _url, id) => json({ app: findApp(apps(), id), children: [] }),
    "POST /api/marketplace/apps": async (req) => {
      const body = await readBody(req, APP_BODY_MAX);
      const rows = apps();
      if (rows.length >= maxApps) throw new ApiError(409, { error: "too_many_apps" });
      const row = createApp(rules, body);
      write(file, [...rows, row]);
      tell(row, "created");
      return json(row, 201);
    },
    "PATCH /api/marketplace/apps/:id": async (req, _url, id) => {
      const body = await readBody(req, APP_BODY_MAX);
      const rows = apps();
      const row = findApp(rows, id);
      const next = patchApp(rules, row, body);
      write(file, rows.map((item) => (item === row ? next : item)));
      const response = json(next);
      // The device clears its probe consent on this (AO19): the address the owner agreed to is gone.
      const moved = rules.appAddressChanged(row.properties, next.properties);
      if (moved) response.headers.set("x-asap-address-changed", "1");
      tell(next, moved ? "address" : "edited");
      return response;
    },
    "DELETE /api/marketplace/apps/:id": (_req, _url, id) => {
      const rows = apps();
      const row = findApp(rows, id);
      // Apps first: a failed second write leaves an installed entry for an app that is gone,
      // which the app skips, never an app whose installation vanished.
      write(file, rows.filter((item) => item._id !== id));
      const map = installed();
      if (Object.hasOwn(map, id)) {
        delete map[id];
        write(installedFile, map);
      }
      tell(row, "removed");
      return new Response(null, { status: 204 });
    },
    "GET /api/marketplace/installed": () => json({ installed: installed() }),
    "POST /api/marketplace/installed": async (req) => {
      const data = (await readBody(req, INSTALLED_BODY_MAX))?.installed;
      if (!isInstalledMap(data)) throw new ApiError(400, { error: "invalid_installed" });
      write(installedFile, data);
      return json({ ok: true, installed: data });
    },
  };
}
