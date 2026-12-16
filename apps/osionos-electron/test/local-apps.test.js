"use strict";

// The files edition's own marketplace (native/localApps.mjs), driven through the local API
// with the app's real address rules, so a rule change there is seen here.

const { it } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const { pathToFileURL } = require("node:url");

const source = path.resolve(__dirname, "../../osionos/app/scripts/bridge-custom-app-rules.mjs");
const available = fs.existsSync(source);
const needsRules = { skip: !available && "app checkout missing bridge-custom-app-rules.mjs" };
const LOCALHOST = "http://localhost:3000";
const LOOPBACK = "http://127.0.0.1:8080";
const LAN = "http://192.168.1.20";
const input = { title: " Dashboard ", custom: true, launchUrl: LOCALHOST };
const props = (row) => Object.fromEntries(row.properties.map(({ key, value }) => [key, value]));

async function setup(t, options = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "local-apps-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const appsFiles = { file: path.join(dir, "apps.json"), installedFile: path.join(dir, "installed-apps.json"), ...options };
  const rules = available ? await import(pathToFileURL(source).href) : {};
  const { createLocalApi } = await import("../native/localApi.mjs");
  const session = { verify: (token) => token === "owner" };
  const api = createLocalApi({ session, appsFiles, rules });
  const call = (method, route, body, authorization = "owner") => api(new Request("app://osionos/api/" + route, {
    method, headers: { authorization }, body: JSON.stringify(body),
  }));
  const request = (method, route, body) => call(method, "marketplace/" + route, body);
  const create = async (body = input) => (await request("POST", "apps", body)).json();
  return { request, call, create, dir, ...appsFiles };
}

it("keeps a local app the owner's own through edits, and removes its installation on delete", needsRules, async (t) => {
  const { request } = await setup(t);
  const created = await request("POST", "apps", { ...input, localOnly: false, visibility: "public", published: true, scope: "workspace:w1" });
  assert.equal(created.status, 201);
  const app = await created.json();
  const route = "apps/" + app._id;
  assert.equal(app.title, "Dashboard");
  assert.equal(app.visibility, undefined);
  // No list was given, so none is stored: the app derives it from launchUrl (AO14).
  assert.deepEqual(props(app), { identifier: app._id, custom: true, localOnly: true, launchKind: "external", launchUrl: LOCALHOST + "/" });
  assert.deepEqual(await (await request("GET", "apps")).json(), [app]);
  assert.deepEqual(await (await request("GET", route)).json(), { app, children: [] });
  const renamed = await request("PATCH", route, { title: " New " });
  assert.equal(renamed.headers.has("x-asap-address-changed"), false);
  assert.deepEqual([(await renamed.clone().json()).title, props(await renamed.json())], ["New", props(app)]);
  const edited = await request("PATCH", route, { properties: [
    { key: "endpoints", value: [{ url: LOOPBACK, healthPath: "/ready", smuggled: 1 }] }, { key: "custom", value: false },
    { key: "identifier", value: "other" }, { key: "launchKind", value: "embed" }, { key: "localOnly", value: false },
    { key: "visibility", value: "public" }, { key: "scope", value: "workspace:w1" }, { key: "published", value: true },
  ] });
  assert.equal(edited.headers.get("x-asap-address-changed"), "1");
  // launchUrl follows the first listed address, and an unknown endpoint key is dropped.
  assert.deepEqual(props(await edited.json()), { ...props(app), launchUrl: LOOPBACK + "/", endpoints: [{ url: LOOPBACK + "/", healthPath: "/ready" }] });
  await request("POST", "installed", { installed: { [app._id]: {}, other: {} } });
  assert.equal((await request("DELETE", route)).status, 204);
  assert.deepEqual(await (await request("GET", "installed")).json(), { installed: { other: {} } });
  const missing = await request("GET", route);
  assert.deepEqual([missing.status, await missing.json()], [404, { error: "not_found" }]);
});

it("holds launchUrl on the first listed address, whichever of the two a request changes", needsRules, async (t) => {
  const { request, create } = await setup(t);
  const listed = await create({ title: "Two", custom: true, endpoints: [{ url: LOOPBACK, id: "here", label: " This machine " }, { url: LAN, healthPath: "/health" }] });
  assert.deepEqual(props(listed).endpoints, [{ url: LOOPBACK + "/", id: "here", label: "This machine" }, { url: LAN + "/", healthPath: "/health" }]);
  assert.equal(props(listed).launchUrl, LOOPBACK + "/");
  const moved = await request("PATCH", "apps/" + listed._id, { properties: [{ key: "launchUrl", value: LOCALHOST }] });
  assert.equal(moved.headers.get("x-asap-address-changed"), "1");
  assert.deepEqual(props(await moved.json()).endpoints, [{ url: LOCALHOST + "/", id: "here", label: "This machine" }, { url: LAN + "/", healthPath: "/health" }]);
});

it("refuses a bad address or shape, and signals only a real address or health-path change (AO16)", needsRules, async (t) => {
  const { request, create } = await setup(t);
  const metadata = "http://169.254.169.254";
  for (const body of [{ launchUrl: metadata }, { endpoints: [{ url: metadata }] }, { launchUrl: undefined }]) {
    const response = await request("POST", "apps", { ...input, ...body });
    const refusal = await response.json();
    assert.deepEqual([response.status, refusal.error, typeof refusal.message], [400, "invalid_address", "string"]);
  }
  const shapes = [{ title: " " }, { title: "x".repeat(201) }, { custom: false }, { endpoints: [] }, { endpoints: Array(9).fill({ url: LOCALHOST }) },
    { endpoints: [null] }, { endpoints: [{ url: LOCALHOST, healthPath: "/" + "x".repeat(300) }] }];
  for (const body of shapes) assert.equal((await request("POST", "apps", { ...input, ...body })).status, 400, JSON.stringify(body).slice(0, 60));
  const app = await create({ ...input, endpoints: [{ url: LOCALHOST, healthPath: "/a" }] });
  const patch = (body) => request("PATCH", "apps/" + app._id, body);
  const property = (key, value) => ({ properties: [{ key, value }] });
  for (const body of [property("launchUrl", metadata), property("endpoints", [{ url: metadata }]), { icon: 1 }, { properties: [{}] }, []]) {
    assert.equal((await patch(body)).status, 400, JSON.stringify(body));
  }
  assert.equal((await patch(property("launchUrl", LOCALHOST))).headers.has("x-asap-address-changed"), false);
  assert.equal((await patch({ title: "Renamed" })).headers.has("x-asap-address-changed"), false);
  assert.equal((await patch(property("endpoints", [{ url: LOCALHOST, healthPath: "/b" }]))).headers.get("x-asap-address-changed"), "1");
});

it("keeps an unreadable apps file aside instead of writing over it", needsRules, async (t) => {
  const { file, dir, request, create } = await setup(t);
  const kept = () => fs.readdirSync(dir).filter((name) => name.startsWith("apps.json.corrupt-"));
  const oneBadRow = JSON.stringify([{ _id: "a", properties: [] }, { bad: 1 }]);
  fs.writeFileSync(file, oneBadRow);
  assert.deepEqual(await (await request("GET", "apps")).json(), []);
  assert.equal(kept().length, 1);
  const row = await create();
  assert.deepEqual(JSON.parse(fs.readFileSync(file, "utf8")), [row]);
  assert.equal(fs.readFileSync(path.join(dir, kept()[0]), "utf8"), oneBadRow);
  fs.writeFileSync(path.join(dir, "installed-apps.json"), "{");
  assert.deepEqual(await (await request("GET", "installed")).json(), { installed: {} });
  assert.equal(fs.readdirSync(dir).filter((name) => name.startsWith("installed-apps.json.corrupt-")).length, 1);
});

it("refuses one app past the cap it was given", needsRules, async (t) => {
  const { request, create } = await setup(t, { maxApps: 2 });
  await create();
  await create();
  const full = await request("POST", "apps", input);
  assert.deepEqual([full.status, await full.json()], [409, { error: "too_many_apps" }]);
  assert.equal((await (await request("GET", "apps")).json()).length, 2);
});

it("bounds installed data and preserves the last valid map", async (t) => {
  const { request } = await setup(t);
  const save = (installed) => request("POST", "installed", { installed });
  const installed = { "app.one": { pinned: true } };
  assert.equal((await save(installed)).status, 200);
  for (const bad of [null, [], { a: [] }, { a: null }, { a: 1 }, { "bad id": {} }, { ["a".repeat(201)]: {} }]) {
    assert.equal((await save(bad)).status, 400);
  }
  assert.equal((await save({ a: { text: "x".repeat(65536) } })).status, 413);
  assert.deepEqual(await (await request("GET", "installed")).json(), { installed });
});

it("requires the owner and leaves publishing and workspace paths unserved (AO13, AO23)", async (t) => {
  const { call } = await setup(t);
  assert.equal((await call("GET", "marketplace/apps", undefined, "")).status, 401);
  for (const route of ["marketplace/publish", "workspaces/w/marketplace/apps", "marketplace/workspaces/w/apps"]) {
    const response = await call("POST", route, input);
    assert.deepEqual([response.status, await response.json()], [404, { error: "not_served" }]);
  }
});

it("serves no workspace approval route: this edition is one person's own space (AO57)", async (t) => {
  const { call } = await setup(t);
  const workspace = "11111111-2222-4333-8444-555555555555";
  const app = "66666666-7777-4888-8999-aaaaaaaaaaaa";
  const share = `workspaces/${workspace}/apps`;
  for (const [method, route, body] of [
    ["GET", share], ["POST", share, { appId: app }], ["GET", `${share}/${app}`], ["GET", `${share}/${app}/launch`],
    ["POST", `${share}/${app}/decision`, { decision: "approve" }], ["DELETE", `${share}/${app}`],
  ]) {
    const response = await call(method, route, body);
    assert.deepEqual([response.status, await response.json()], [404, { error: "not_served" }], `${method} ${route}`);
  }
});

it("serves no marketplace route without the address rules", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "local-apps-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const { createLocalApi } = await import("../native/localApi.mjs");
  const { routes } = createLocalApi({ session: { verify: () => true }, appsFiles: { file: path.join(dir, "a.json"), installedFile: path.join(dir, "i.json") } });
  assert.deepEqual(routes.filter((route) => route.includes("/marketplace")), []);
});
