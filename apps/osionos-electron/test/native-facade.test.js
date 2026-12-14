"use strict";
// The facade core (groot F14 ruling D2/D3): the bridge's query-router paths map onto the local
// router's /data/v1 API with the router's key, and the mount list never carries a DSN.
const { describe, it, before, after } = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const path = require("node:path");
const { pathToFileURL } = require("node:url");

const KEY = "k".repeat(64);
const ID = "0b6f1c2a-4c1e-4f7e-9a3b-111111111111";
const MOUNTS = [{ id: ID, engine: "sqlite", label: "Notes", dsn: "/home/me/secret-path.db" }];
const ANSWERS = {
  "/data/v1/schema": { engine: "sqlite", tables: [] },
  "/v1/capabilities": { engines: [{ engine: "postgresql", capabilities: {} }, { engine: "sqlite", capabilities: { window: true } }] },
};
const seen = [];
let router;
let serve;

before(async () => {
  router = http.createServer((req, res) => {
    let body = "";
    req.on("data", (c) => { body += c; });
    req.on("end", () => {
      seen.push({ method: req.method, url: req.url, key: req.headers["x-baas-api-key"], body: body ? JSON.parse(body) : null });
      res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify(ANSWERS[req.url] ?? { rows: [], affected_rows: 0 }));
    });
  });
  const port = await new Promise((resolve) => router.listen(0, "127.0.0.1", () => resolve(router.address().port)));
  const { createFacadeCore } = await import(pathToFileURL(path.join(__dirname, "..", "native", "dataFacade.mjs")).href);
  serve = createFacadeCore({ routerUrl: `http://127.0.0.1:${port}`, key: KEY, mounts: () => MOUNTS });
});
after(() => router.close());

async function call(method, url, body) {
  const r = await serve(method, url, async () => { if (body instanceof Error) throw body; return body ?? {}; });
  return { status: r.status, body: await r.json() };
}

describe("createFacadeCore", () => {
  it("lists mounts by id, name and engine only", async () => {
    const list = await call("GET", "/mounts");
    assert.deepEqual(list.body, [{ id: ID, name: "Notes", engine: "sqlite" }]);
    assert.ok(!JSON.stringify(list.body).includes("secret-path"));
    assert.deepEqual((await call("GET", `/mounts/${ID}/descriptor`)).body, { id: ID, name: "Notes", engine: "sqlite", location: "local" });
    assert.equal((await call("GET", "/mounts/0b6f1c2a-4c1e-4f7e-9a3b-222222222222/descriptor")).status, 404);
  });

  it("maps rows, schema, DDL and capabilities onto /data/v1 with the db id in the body", async () => {
    seen.length = 0;
    await call("POST", `/${ID}/tables/notes`, { op: "insert", data: { title: "hi" }, resource: "other" });
    await call("GET", `/${ID}/schema`);
    await call("POST", `/${ID}/schema/ddl`, { op: "add_column", table: "notes" });
    await call("GET", "/capabilities");
    assert.deepEqual(seen.map(({ method, url, body }) => [method, url, body]), [
      ["POST", "/data/v1/query", { dbId: ID, operation: { op: "insert", data: { title: "hi" }, resource: "notes" } }],
      ["POST", "/data/v1/schema", { dbId: ID }],
      ["GET", "/v1/capabilities", null],
      ["POST", "/data/v1/schema/ddl", { dbId: ID, ddl: { op: "add_column", table: "notes" } }],
      ["GET", "/v1/capabilities", null],
    ]);
    assert.ok(seen.every((s) => s.key === KEY));
  });

  it("asks the router for the database's change token with nothing but the op", async () => {
    seen.length = 0;
    await call("GET", `/${ID}/changes`);
    assert.deepEqual(seen.map(({ method, url, body }) => [method, url, body]), [
      ["POST", "/data/v1/query", { dbId: ID, operation: { op: "changes" } }],
    ]);
  });

  it("adds the engine's capabilities to a schema that names none", async () => {
    assert.deepEqual((await call("GET", `/${ID}/schema`)).body, { engine: "sqlite", tables: [], capabilities: { window: true } });
  });

  it("answers what it does not serve with 404, and a body error with its status", async () => {
    assert.equal((await call("POST", "/txn")).status, 404);
    assert.equal((await call("GET", "/not-a-uuid/schema")).status, 404);
    assert.equal((await call("POST", `/${ID}/tables/notes`, Object.assign(new Error("bad"), { status: 400 }))).status, 400);
  });

  // MA10 (devil 2026-12-14): a raw SELECT of a CLR/UDT/sql_variant column aborts a nano router,
  // so the facade must never grow a route that reaches /nano/v1/raw.
  it("never forwards the router's raw SQL path", async () => {
    for (const base of ["/nano/v1/raw", "/v1/raw", "/data/v1/raw", "/query-router/v1/raw"]) {
      for (const url of [base, `${base}?x=1`]) {
        const count = seen.length;
        assert.equal((await call("POST", url, { sql: "SELECT 1" })).status, 404);
        assert.equal(seen.length, count);
        assert.ok(!seen.some((s) => s.url.includes("raw")));
      }
    }
  });

  it("answers 503 while no router runs", async () => {
    const idle = (await import(pathToFileURL(path.join(__dirname, "..", "native", "dataFacade.mjs")).href)).createFacadeCore({ routerUrl: () => null, key: KEY, mounts: () => MOUNTS });
    const r = await idle("GET", `/${ID}/schema`, async () => ({}));
    const body = await r.json();
    assert.equal(r.status, 503);
    assert.equal(body.error, "engine_unavailable");
    assert.equal(body.reason, "router_down");
    assert.equal(body.message, "The local database router is not answering.");
  });
});

describe("createFacadeCore timeout classification", () => {
  const PG_ID = "0b6f1c2a-4c1e-4f7e-9a3b-333333333333";
  const MIXED_MOUNTS = [
    { id: ID, engine: "sqlite", label: "Notes", dsn: "/Users/me/Documents/secret-path.db" },
    { id: PG_ID, engine: "postgresql", label: "Warehouse", dsn: "postgres://user:pass@localhost/db" },
  ];
  let hang;
  let hangUrl;
  let createFacadeCore;

  before(async () => {
    hang = http.createServer(() => {});
    const port = await new Promise((resolve) => hang.listen(0, "127.0.0.1", () => resolve(hang.address().port)));
    hangUrl = `http://127.0.0.1:${port}`;
    ({ createFacadeCore } = await import(pathToFileURL(path.join(__dirname, "..", "native", "dataFacade.mjs")).href));
  });
  after(() => { hang.closeAllConnections(); hang.close(); });

  it("reports router_down when no router URL is set", async () => {
    const facade = createFacadeCore({ routerUrl: () => null, key: KEY, mounts: () => MIXED_MOUNTS, timeoutMs: 50, platform: "darwin" });
    const r = await facade("GET", `/${ID}/schema`, async () => ({}));
    const body = await r.json();
    assert.equal(r.status, 503);
    assert.equal(body.reason, "router_down");
    assert.ok(!JSON.stringify(body).includes("secret-path"));
  });

  it("reports permission_wait when a sqlite mount times out on darwin", async () => {
    const facade = createFacadeCore({ routerUrl: hangUrl, key: KEY, mounts: () => MIXED_MOUNTS, timeoutMs: 50, platform: "darwin" });
    const r = await facade("POST", `/${ID}/tables/notes`, async () => ({ op: "select" }));
    const body = await r.json();
    assert.equal(r.status, 503);
    assert.equal(body.reason, "permission_wait");
    assert.match(body.message, /Files and Folders/);
    assert.ok(!JSON.stringify(body).includes("secret-path"));
  });

  it("reports timeout for non-darwin sqlite or non-sqlite mounts", async () => {
    const linuxFacade = createFacadeCore({ routerUrl: hangUrl, key: KEY, mounts: () => MIXED_MOUNTS, timeoutMs: 50, platform: "linux" });
    const rLinux = await linuxFacade("GET", `/${ID}/changes`, async () => ({}));
    const bodyLinux = await rLinux.json();
    assert.equal(rLinux.status, 503);
    assert.equal(bodyLinux.reason, "timeout");
    assert.equal(bodyLinux.message, "The database did not answer within 0.05 seconds.");
    assert.ok(!JSON.stringify(bodyLinux).includes("secret-path"));

    const darwinFacade = createFacadeCore({ routerUrl: hangUrl, key: KEY, mounts: () => MIXED_MOUNTS, timeoutMs: 50, platform: "darwin" });
    const rPg = await darwinFacade("POST", `/${PG_ID}/schema/ddl`, async () => ({ op: "add_column" }));
    const bodyPg = await rPg.json();
    assert.equal(rPg.status, 503);
    assert.equal(bodyPg.reason, "timeout");
    assert.ok(!JSON.stringify(bodyPg).includes("postgres://"));
  });
});
