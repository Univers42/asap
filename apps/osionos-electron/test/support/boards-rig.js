"use strict";
// A files-edition local API with the whiteboard served from the workspace folders, for the
// board suites. Needs the bundled codec: CODEC_DEPS=<dir> node native/build-codec.mjs
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { pathToFileURL } = require("node:url");

const NATIVE = path.join(__dirname, "..", "..", "native");
const CODEC = path.join(NATIVE, ".generated", "omdCodec.mjs");
const load = (name) => import(pathToFileURL(path.join(NATIVE, name)).href);
const BOARDS = "/api/whiteboard/v1/boards";
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(64)]);

const sceneOf = (count, extra = {}) => ({ type: "osidraw", version: 1, elements: Array.from({ length: count }, (_, i) => ({ id: `e${i}`, isDeleted: false, x: i, y: 0, width: 1, height: 1 })), ...extra });

async function boardsRig() {
  assert.ok(fs.existsSync(CODEC), `missing ${CODEC}: run native/build-codec.mjs first`);
  const codec = await import(pathToFileURL(CODEC).href);
  const [{ createLocalSession }, { openRegistry }, { createLocalApi }, { createLocalBoards }] = await Promise.all(["localSession.mjs", "localWorkspaces.mjs", "localApi.mjs", "localBoards.mjs"].map(load));
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "asap-boards-"));
  const registry = openRegistry({ configPath: path.join(home, "userData", "workspaces.json"), base: path.join(home, "Documents", "ASAP"), codec, trash: async () => {} });
  const session = createLocalSession({ ownerId: registry.ownerId, workspaces: registry.list });
  const clock = { ms: Date.parse("2026-12-16T12:00:00Z") };
  const api = createLocalApi({ session, registry, boards: createLocalBoards({ registry, contract: codec.boardContract, now: () => clock.ms }) });

  async function send(method, route, { body, headers = {}, bearer } = {}) {
    const text = body !== undefined && typeof body !== "string" && !Buffer.isBuffer(body);
    const res = await api(new Request(`app://osionos${route}`, {
      method, body: text ? JSON.stringify(body) : body,
      headers: { ...(text ? { "content-type": "application/json" } : {}), ...(bearer ? { authorization: `Bearer ${bearer}` } : {}), ...headers },
    }));
    const bytes = Buffer.from(await res.arrayBuffer());
    let json = null;
    try { json = JSON.parse(bytes.toString("utf8")); } catch { /* a picture or an empty answer */ }
    return { status: res.status, json, bytes, headers: res.headers, code: json?.error?.code ?? null };
  }

  const consumed = await send("POST", "/api/auth/bridge/consume", { body: { token: session.handoffToken() } });
  const jwt = consumed.json.session.accessToken;
  const mint = () => send("POST", "/api/whiteboard/token", { body: {}, bearer: jwt });
  const bearer = (await mint()).json.token;
  const workspace = registry.list()[0];
  const dirOf = (w = workspace) => path.join(w.settings.localFolder, ".whiteboards");
  // A board route under the whiteboard bearer, in the first workspace unless the path names one.
  const board = (method, rest = "", options = {}) => send(method, `${BOARDS}${rest}`, { bearer, ...options });
  const inWs = (rest, w = workspace) => `${rest}${rest.includes("?") ? "&" : "?"}workspaceId=${w._id}`;
  const create = (slug, title = "Plan", w = workspace) => board("POST", inWs("", w), { body: slug ? { title, slug } : { title } });
  const save = (slug, scene, rev, w = workspace, query = "") => board("PUT", inWs(`/${slug}${query}`, w), { body: scene, headers: { "if-match": `"${rev}"` } });
  return { home, registry, session, clock, api, contract: codec.boardContract, send, jwt, mint, bearer, workspace, dirOf, board, inWs, create, save };
}

module.exports = { boardsRig, sceneOf, PNG, BOARDS, load };
