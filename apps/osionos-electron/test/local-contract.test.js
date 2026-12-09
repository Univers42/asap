"use strict";
// groot ADR 0092 F11: the files edition's local API answers every route it shares with the
// bridge in the bridge's shape. The shapes are recorded from the real bridge by the app's
// tests/bridge/local-contract-record.test.mjs; this replays the same requests here and holds
// each answer to them: every key the bridge sends is sent, with the same JSON type.
// Caveat: a shape, not a value (see the recorder). A null on either side matches any type, and
// an empty recorded list checks nothing inside it, so a key that is null or empty in the
// recording is only checked for presence. Extra local keys are allowed.
const { describe, it, before } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { pathToFileURL } = require("node:url");

const NATIVE = path.join(__dirname, "..", "native");
const FIXTURE = path.join(__dirname, "..", "..", "osionos", "app", "tests", "bridge", "fixtures", "local-contract.json");
const load = (file) => import(pathToFileURL(path.join(NATIVE, file)).href);

/** Where `local` does not carry `bridge`'s keys or types, as "path: reason" lines. */
function shapeGaps(bridge, local, at = "$") {
  if (bridge === "null" || local === "null") return [];
  if (Array.isArray(bridge)) {
    if (!Array.isArray(local)) return [`${at}: list expected, got ${JSON.stringify(local)}`];
    return bridge.length && local.length ? shapeGaps(bridge[0], local[0], `${at}[]`) : [];
  }
  if (bridge && typeof bridge === "object") {
    if (!local || typeof local !== "object" || Array.isArray(local)) return [`${at}: object expected`];
    return Object.keys(bridge).flatMap((key) => (key in local ? shapeGaps(bridge[key], local[key], `${at}.${key}`) : [`${at}.${key}: missing`]));
  }
  return bridge === local ? [] : [`${at}: ${bridge} expected, got ${local}`];
}

describe("the local API answers in the bridge's shapes (F11)", { skip: !fs.existsSync(FIXTURE) && "app checkout predates the recorded contract" }, () => {
  let shapeOf, codec, openRegistry, createLocalSession, createLocalApi;
  before(async () => {
    ({ shapeOf } = await import(pathToFileURL(path.join(FIXTURE, "..", "..", "support", "json-shape.mjs")).href));
    codec = await load(path.join(".generated", "omdCodec.mjs"));
    ({ openRegistry } = await load("localWorkspaces.mjs"));
    ({ createLocalSession } = await load("localSession.mjs"));
    ({ createLocalApi } = await load("localApi.mjs"));
  });

  it("replays every recorded request", async () => {
    const { requests, shapes } = JSON.parse(fs.readFileSync(FIXTURE, "utf8"));
    const home = fs.mkdtempSync(path.join(os.tmpdir(), "asap-contract-"));
    const registry = openRegistry({ configPath: path.join(home, "workspaces.json"), base: path.join(home, "ASAP"), codec, trash: async (p) => fs.rmSync(p, { recursive: true }) });
    const session = createLocalSession({ ownerId: registry.ownerId, workspaces: registry.list });
    const api = createLocalApi({ session, registry });
    const consumed = await api(new Request("app://osionos/api/auth/bridge/consume", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ token: session.handoffToken() }) }));
    const headers = { "content-type": "application/json", authorization: `Bearer ${(await consumed.json()).session.accessToken}` };
    const workspaceId = registry.list()[0]._id;
    const page = registry.store(workspaceId).create({ title: "A private plan", content: [{ id: "b1", type: "paragraph", content: "the plan" }, { id: "t1", type: "to_do", content: "buy bread", dueAt: "2026-12-10" }] }).page;
    const fill = (text) => text.replace(/\{(\w+)\}/g, (_, key) => ({ workspaceId, pageId: page._id })[key]);

    const gaps = [];
    for (const [request, body] of requests) {
      const [method, route] = request.split(" ");
      const answer = await api(new Request(`app://osionos${fill(route)}`, { method, headers, body: body === undefined ? undefined : fill(JSON.stringify(body)) }));
      const recorded = shapes[request];
      if (answer.status !== recorded.status) gaps.push(`${request}: status ${answer.status}, bridge ${recorded.status}`);
      gaps.push(...shapeGaps(recorded.body, shapeOf(await answer.json())).map((gap) => `${request} ${gap}`));
    }
    assert.deepEqual(gaps, []);
  });
});
