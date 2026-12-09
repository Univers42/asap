"use strict";
// The /query/v1 facade (groot ADR 0091 L17–L20): the bridge's query-router calls map onto the
// local router's /data/v1 API, the key is required, and the mount list never carries a DSN.
const { describe, it, before, after } = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const path = require("node:path");
const { pathToFileURL } = require("node:url");

const KEY = "k".repeat(64);
const ID = "0b6f1c2a-4c1e-4f7e-9a3b-111111111111";
const MOUNTS = [{ id: ID, engine: "sqlite", label: "Notes", dsn: "/home/me/secret-path.db" }];
const seen = [];
let router;
let facade;

function listen(server) {
  return new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve(server.address().port)));
}

before(async () => {
  router = http.createServer((req, res) => {
    let body = "";
    req.on("data", (c) => { body += c; });
    req.on("end", () => {
      seen.push({ method: req.method, url: req.url, key: req.headers["x-baas-api-key"], body: body ? JSON.parse(body) : null });
      res.writeHead(200, { "Content-Type": "application/json" }).end('{"rows":[],"affected_rows":0}');
    });
  });
  const routerPort = await listen(router);
  const { createDataFacade } = await import(pathToFileURL(path.join(__dirname, "..", "native", "dataFacade.mjs")).href);
  const handle = createDataFacade({ routerUrl: `http://127.0.0.1:${routerPort}`, key: KEY, mounts: () => MOUNTS });
  facade = http.createServer((req, res) => handle(req, res, req.url));
  facade.port = await listen(facade);
});
after(() => { router.close(); facade.close(); });

async function call(method, url, { key = KEY, body, bearer = false } = {}) {
  const headers = { "Content-Type": "application/json", ...(bearer ? { Authorization: `Bearer ${key}` } : { "X-Baas-Api-Key": key }) };
  const r = await fetch(`http://127.0.0.1:${facade.port}${url}`, { method, headers, body: body && JSON.stringify(body) });
  return { status: r.status, body: await r.json() };
}

describe("dataFacade", () => {
  it("refuses a missing or wrong key before anything reaches the router", async () => {
    seen.length = 0;
    assert.equal((await call("GET", "/mounts", { key: "" })).status, 401);
    assert.equal((await call("GET", `/${ID}/schema`, { key: "x".repeat(64) })).status, 401);
    assert.equal(seen.length, 0);
  });

  it("lists mounts by id, name and engine only (a Bearer key, as the bridge sends it)", async () => {
    const list = await call("GET", "/mounts", { bearer: true });
    assert.deepEqual(list.body, [{ id: ID, name: "Notes", engine: "sqlite" }]);
    assert.ok(!JSON.stringify(list.body).includes("secret-path"));
    assert.deepEqual((await call("GET", `/mounts/${ID}/descriptor`, { bearer: true })).body, { id: ID, name: "Notes", engine: "sqlite", location: "local" });
    assert.equal((await call("GET", "/mounts/0b6f1c2a-4c1e-4f7e-9a3b-222222222222/descriptor", { bearer: true })).status, 404);
  });

  it("maps rows, schema, DDL and capabilities onto /data/v1 with the db id in the body", async () => {
    seen.length = 0;
    await call("POST", `/${ID}/tables/notes`, { body: { op: "insert", data: { title: "hi" }, resource: "other" } });
    await call("GET", `/${ID}/schema`);
    await call("POST", `/${ID}/schema/ddl`, { body: { op: "add_column", table: "notes" } });
    await call("GET", "/capabilities");
    assert.deepEqual(seen.map(({ method, url, body }) => [method, url, body]), [
      ["POST", "/data/v1/query", { dbId: ID, operation: { op: "insert", data: { title: "hi" }, resource: "notes" } }],
      ["POST", "/data/v1/schema", { dbId: ID }],
      ["POST", "/data/v1/schema/ddl", { dbId: ID, ddl: { op: "add_column", table: "notes" } }],
      ["GET", "/v1/capabilities", null],
    ]);
    assert.ok(seen.every((s) => s.key === KEY));
  });

  it("answers what it does not serve with 404, and a non-JSON body with 400", async () => {
    assert.equal((await call("POST", "/txn", { body: {} })).status, 404);
    assert.equal((await call("GET", "/not-a-uuid/schema")).status, 404);
    const r = await fetch(`http://127.0.0.1:${facade.port}/${ID}/tables/notes`, { method: "POST", headers: { "X-Baas-Api-Key": KEY }, body: "{oops" });
    assert.equal(r.status, 400);
  });
});
