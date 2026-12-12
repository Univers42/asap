"use strict";
// Saved views of attached tables, kept by the files edition (native/liveViews.mjs).
const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { pathToFileURL } = require("node:url");

const load = (name) => import(pathToFileURL(path.join(__dirname, "..", "native", name)).href);

async function rig() {
  const { createLocalApi } = await load("localApi.mjs");
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "asap-views-")), "nested", "live-views.json");
  const make = () => createLocalApi({ session: { verify: (h) => h === "Bearer t" }, registry: { stores: () => [], list: () => [] }, viewsFile: file });
  const call = async (api, method, p, body, token = "t") => {
    const res = await api(new Request(`app://osionos${p}`, { method, body: body === undefined ? undefined : JSON.stringify(body), headers: { "content-type": "application/json", authorization: `Bearer ${token}` } }));
    return { status: res.status, body: await res.json() };
  };
  return { file, make, call };
}

describe("saved views of attached tables", () => {
  it("answers no saved views before any were kept, and never a 404", async () => {
    const { make, call } = await rig();
    assert.deepEqual(await call(make(), "GET", "/api/object-databases?dbKey=liveviews%3Am1%3Atitles"), { status: 200, body: { databases: [] } });
  });

  it("keeps a table's views across a restart, in a file only the owner reads", async () => {
    const { file, make, call } = await rig();
    const views = { v1: { id: "v1", type: "table", sorts: [{ propertyId: "year", direction: "desc" }] } };
    assert.equal((await call(make(), "POST", "/api/object-databases", { dbKey: "liveviews:m1:titles", title: "Live views", state: { views } })).status, 200);
    const again = await call(make(), "GET", "/api/object-databases?dbKey=liveviews%3Am1%3Atitles");
    assert.deepEqual(again.body.databases[0].state.views, views);
    assert.deepEqual((await call(make(), "GET", "/api/object-databases?dbKey=liveviews%3Am1%3Aother")).body, { databases: [] });
    if (process.platform !== "win32") assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  });

  it("refuses any key that is not a table's saved views, and anyone not signed in", async () => {
    const { file, make, call } = await rig();
    const api = make();
    assert.equal((await call(api, "POST", "/api/object-databases", { dbKey: "page-db-1", title: "x", state: { databases: {} } })).status, 422);
    assert.equal((await call(api, "POST", "/api/object-databases", { dbKey: "liveviews:m1:t", state: { views: [] } })).status, 422);
    assert.equal((await call(api, "POST", "/api/object-databases", { dbKey: `liveviews:${"x".repeat(200)}`, state: { views: {} } })).status, 422);
    assert.equal((await call(api, "GET", "/api/object-databases?dbKey=liveviews%3Am1%3At", undefined, "other")).status, 401);
    assert.equal(fs.existsSync(file), false);
  });

  it("opens on defaults when the file is damaged", async () => {
    const { file, make, call } = await rig();
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, "{not json");
    assert.deepEqual((await call(make(), "GET", "/api/object-databases?dbKey=liveviews%3Am1%3At")).body, { databases: [] });
  });
});
