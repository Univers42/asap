"use strict";
// The files-only Local /api (groot ADR 0092): the app's own requests, answered from a folder.
// Needs the bundled codec: CODEC_DEPS=<dir> node native/build-codec.mjs
const { describe, it, before } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { pathToFileURL } = require("node:url");

const NATIVE = path.join(__dirname, "..", "native");
const CODEC = path.join(NATIVE, ".generated", "omdCodec.mjs");
const load = (name) => import(pathToFileURL(path.join(NATIVE, name)).href);
let codec, createLocalSession, openRegistry, createLocalApi, createLocalBoards;

before(async () => {
  assert.ok(fs.existsSync(CODEC), `missing ${CODEC}: run native/build-codec.mjs first`);
  codec = await import(pathToFileURL(CODEC).href);
  ({ createLocalSession } = await load("localSession.mjs"));
  ({ openRegistry } = await load("localWorkspaces.mjs"));
  ({ createLocalApi } = await load("localApi.mjs"));
  ({ createLocalBoards } = await load("localBoards.mjs"));
});

function rig({ graph = false } = {}) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "asap-local-"));
  const trashed = [];
  const trash = async (abs) => { trashed.push(abs); fs.renameSync(abs, path.join(home, `trashed-${trashed.length}`)); };
  const registry = openRegistry({ configPath: path.join(home, "userData", "workspaces.json"), base: path.join(home, "Documents", "ASAP"), codec, trash });
  const session = createLocalSession({ ownerId: registry.ownerId, workspaces: registry.list });
  const api = createLocalApi({ session, registry, ...(graph ? { pagesToGraph: codec.pagesToGraph } : {}) });
  let token = null;
  const call = async (method, p, body, headers = {}) => {
    const res = await api(new Request(`app://osionos${p}`, {
      method, body: body === undefined ? undefined : JSON.stringify(body),
      headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}), ...headers },
    }));
    const text = await res.text();
    return { status: res.status, body: text ? JSON.parse(text) : null };
  };
  const signIn = async () => {
    const r = await call("POST", "/api/auth/bridge/consume", { token: session.handoffToken() });
    token = r.body.session.accessToken;
    return r;
  };
  return { home, trashed, registry, session, call, signIn, workspaceDir: () => registry.list()[0].settings.localFolder };
}

const para = (id, content, extra = {}) => ({ id, type: "paragraph", content, ...extra });

describe("local session", () => {
  it("trades the handoff once, then refuses it", async () => {
    const { call, signIn, session } = rig();
    const spent = session.handoffToken();
    const first = await signIn();
    assert.equal(first.status, 200);
    assert.equal(first.body.ok, true);
    assert.match(first.body.session.accessToken, /^osionos_v1\./);
    assert.equal(first.body.session.privateWorkspaces.length, 1);
    assert.equal((await call("POST", "/api/auth/bridge/consume", { token: spent })).status, 401);
  });

  it("burns the handoff on a wrong guess", () => {
    const { session } = rig();
    const real = session.handoffToken();
    assert.equal(session.consume("guess"), null);
    assert.equal(session.consume(real), null);
  });

  it("rotates refresh tokens and revokes the family on reuse", async () => {
    const { call, signIn } = rig();
    const { body } = await signIn();
    const first = await call("POST", "/api/auth/bridge/refresh", { refreshToken: body.session.refreshToken });
    assert.equal(first.status, 200);
    assert.match(first.body.refreshToken, /^osb_rt\./);
    const reused = await call("POST", "/api/auth/bridge/refresh", { refreshToken: body.session.refreshToken });
    assert.deepEqual([reused.status, reused.body.code], [401, "refresh_token_reused"]);
    const after = await call("POST", "/api/auth/bridge/refresh", { refreshToken: first.body.refreshToken });
    assert.equal(after.body.code, "session_revoked");
  });

  it("refuses signed-in routes without a token, and logout ends the session", async () => {
    const { call, signIn } = rig();
    assert.equal((await call("GET", "/api/workspaces")).status, 401);
    await signIn();
    assert.equal((await call("GET", "/api/workspaces")).status, 200);
    assert.equal((await call("POST", "/api/auth/bridge/logout")).status, 204);
    assert.equal((await call("GET", "/api/workspaces")).status, 401);
  });
});

describe("pages as files", () => {
  it("creates, lists without content, saves with a version and refuses a stale save", async () => {
    const { call, signIn, registry, workspaceDir } = rig();
    await signIn();
    const workspaceId = registry.list()[0]._id;
    const created = await call("POST", "/api/pages", { workspaceId, title: "Plans", content: [para("b1", "first")] });
    assert.equal(created.status, 201);
    const id = created.body._id;
    assert.ok(fs.existsSync(path.join(workspaceDir(), "Plans.omd")));

    const all = await call("GET", `/api/pages/all?workspaceId=${workspaceId}`);
    assert.equal(all.body.length, 1);
    assert.equal("content" in all.body[0], false, "the list must not carry content: the app merges with `?? cached`");

    const saved = await call("PATCH", `/api/pages/${id}`, { content: [para("b1", "second")], baseVersion: 0 });
    assert.deepEqual([saved.status, saved.body.version], [200, 1]);
    const stale = await call("PATCH", `/api/pages/${id}`, { content: [para("b1", "lost")], baseVersion: 0 });
    assert.equal(stale.status, 409);
    assert.equal(stale.body.code, "version_conflict");
    assert.equal(stale.body.details.content[0].content, "second");
  });

  it("reads an outside edit, follows a title rename, and derives the parent from the folder", async () => {
    const { call, signIn, registry, workspaceDir } = rig();
    await signIn();
    const workspaceId = registry.list()[0]._id;
    const parent = (await call("POST", "/api/pages", { workspaceId, title: "Trip" })).body;
    const child = (await call("POST", "/api/pages", { workspaceId, title: "Day 1", parentPageId: parent._id, content: [para("c1", "walk")] })).body;
    const childFile = path.join(workspaceDir(), "Trip", "Day 1.omd");
    assert.ok(fs.existsSync(childFile));
    assert.equal(child.parentPageId, parent._id);

    fs.writeFileSync(childFile, fs.readFileSync(childFile, "utf8").replace("walk", "swim"));
    const read = await call("GET", `/api/pages/${child._id}`);
    assert.equal(read.body.content[0].content, "swim");

    await call("PATCH", `/api/pages/${parent._id}`, { title: "Holiday" });
    assert.ok(fs.existsSync(path.join(workspaceDir(), "Holiday.omd")));
    assert.ok(fs.existsSync(path.join(workspaceDir(), "Holiday", "Day 1.omd")), "children move with the parent");
    assert.equal((await call("GET", `/api/pages/${child._id}`)).body.parentPageId, parent._id);
  });

  it("deletes a page and its children to the trash (F4)", async () => {
    const { call, signIn, registry, trashed, workspaceDir } = rig();
    await signIn();
    const workspaceId = registry.list()[0]._id;
    const parent = (await call("POST", "/api/pages", { workspaceId, title: "Old" })).body;
    const child = (await call("POST", "/api/pages", { workspaceId, title: "Older", parentPageId: parent._id })).body;
    const gone = await call("DELETE", `/api/pages/${parent._id}`);
    assert.deepEqual(gone.body.deletedIds.sort(), [parent._id, child._id].sort());
    assert.deepEqual(trashed.map((p) => path.relative(workspaceDir(), p)).sort(), ["Old", "Old.omd"]);
    assert.equal((await call("GET", `/api/pages/${child._id}`)).status, 404);
  });

  it("keeps blocks Markdown cannot hold, until the body is edited by hand", async () => {
    const { call, signIn, registry, workspaceDir } = rig();
    await signIn();
    const workspaceId = registry.list()[0]._id;
    const lossy = [para("p1", "hi", { placeholderText: "Type here" })];
    const page = (await call("POST", "/api/pages", { workspaceId, title: "Exact", content: lossy })).body;
    assert.deepEqual((await call("GET", `/api/pages/${page._id}`)).body.content, lossy);
    const file = path.join(workspaceDir(), "Exact.omd");
    fs.writeFileSync(file, fs.readFileSync(file, "utf8").replace(/\nhi$/, "\nhello"));
    assert.equal((await call("GET", `/api/pages/${page._id}`)).body.content[0].content, "hello");
  });

  it("gives a hand-made file an id and keeps both copies of a duplicated id (F3)", async () => {
    const { call, signIn, registry, workspaceDir } = rig();
    await signIn();
    const workspaceId = registry.list()[0]._id;
    fs.writeFileSync(path.join(workspaceDir(), "Notes.omd"), "# Notes\n\nfrom vim\n");
    const page = (await call("POST", "/api/pages", { workspaceId, title: "Shared" })).body;
    fs.copyFileSync(path.join(workspaceDir(), "Shared.omd"), path.join(workspaceDir(), "Shared (conflicted copy).omd"));
    const all = (await call("GET", `/api/pages/all?workspaceId=${workspaceId}`)).body;
    assert.equal(all.length, 3);
    assert.ok(all.some((p) => p._id === page._id));
    assert.equal(all.filter((p) => p._id.startsWith(`${page._id}~copy-`)).length, 1);
    assert.match(fs.readFileSync(path.join(workspaceDir(), "Notes.omd"), "utf8"), /^---\n(.*\n)*id: "/);
  });

  it("searches titles and bodies, and answers unknown routes not_served", async () => {
    const { call, signIn, registry } = rig();
    await signIn();
    const workspaceId = registry.list()[0]._id;
    await call("POST", "/api/pages", { workspaceId, title: "Recipes", content: [para("r1", "a tomato soup")] });
    const hits = (await call("GET", `/api/pages/search?workspaceId=${workspaceId}&q=tomato`)).body;
    assert.equal(hits.length, 1);
    assert.match(hits[0].snippet, /tomato/);
    assert.deepEqual(await call("GET", "/api/chat/rooms"), { status: 404, body: { error: "not_served" } });
    assert.deepEqual((await call("GET", "/api/capabilities")).body, { capabilities: { recs: false, publish: false, mediaSign: false, h6Attach: false, appApprovals: false, aiLocal: false } });
  });

  it("answers the owner's pages and to-dos as the bridge's self-data rows", async () => {
    const { call, signIn, registry } = rig();
    await signIn();
    const workspaceId = registry.list()[0]._id;
    const todo = (id, content, extra = {}) => ({ id, type: "to_do", content, ...extra });
    const made = (await call("POST", "/api/pages", { workspaceId, title: "Errands", content: [
      todo("t1", "buy bread", { checked: true, dueAt: "2026-12-10" }),
      para("p1", "notes", { children: [todo("t2", "call the bank", { dueAt: "not a date" })] }),
    ] })).body;
    const tasks = (await call("GET", "/api/account/self-data/my-tasks")).body;
    assert.deepEqual([tasks.ok, tasks.source, tasks.truncated], [true, "my-tasks", false]);
    assert.deepEqual(tasks.columns, ["page_id", "block_id", "workspace_id", "content", "checked", "due_at", "updated_at"]);
    assert.deepEqual(tasks.rows.map((r) => [r.page_id, r.block_id, r.workspace_id, r.content, r.checked, r.due_at]), [
      [made._id, "t1", workspaceId, "buy bread", true, "2026-12-10T00:00:00.000Z"],
      [made._id, "t2", workspaceId, "call the bank", false, null],
    ]);
    const pages = (await call("GET", "/api/account/self-data/my-pages")).body;
    assert.equal(pages.rows.length, 1);
    assert.deepEqual(Object.keys(pages.rows[0]), pages.columns);
    assert.equal(pages.rows[0].id, made._id);
    const open = (await call("GET", "/api/tasks?due=all")).body;
    assert.deepEqual(open, { ok: true, tasks: [{ pageId: made._id, blockId: "t2", workspaceId, content: "call the bank", checked: false, dueAt: null }] });
    assert.deepEqual((await call("GET", "/api/tasks?due=week")).body.tasks, []);
    const workspaces = (await call("GET", "/api/account/self-data/my-workspaces")).body;
    assert.deepEqual(workspaces.rows.map((r) => [Object.keys(r), r.role]), [[workspaces.columns, "owner"]]);
    assert.deepEqual((await call("GET", "/api/account/self-data/my-connections")).body.rows, []);
    assert.deepEqual(await call("GET", "/api/account/self-data/my-followers"), { status: 404, body: { error: "unknown_self_source", message: "This data source does not exist." } });
    assert.equal((await call("GET", "/api/account/self-data/__proto__")).status, 404);
  });
});

describe("local graph (the Second Brain's data, read from the workspace folders)", () => {
  const nodeId = (page) => `osionos:osionos_pages:${page._id}`;
  const shape = (graph) => ({
    nodes: graph.nodes.map((n) => [n.id, n.resource, n.data.title]).sort(),
    edges: graph.edges.map((e) => [e.from, e.to, e.type]).sort(),
  });

  it("answers the bridge's page graph: a node per page, its folder as parent, its mentions as links", async () => {
    const { call, signIn, registry } = rig({ graph: true });
    await signIn();
    const workspaceId = registry.list()[0]._id;
    const make = async (body) => (await call("POST", "/api/pages", { workspaceId, ...body })).body;
    const projects = await make({ title: "Projects" });
    const roadmap = await make({ title: "Roadmap", parentPageId: projects._id });
    const notes = await make({ title: "Notes", content: [
      para("n1", `see [[page:${roadmap._id}]] twice [[page:${roadmap._id}]]`, { children: [para("n2", `and [[page:${projects._id}]], a page that is gone [[page:gone]]`)] }),
    ] });
    await call("PATCH", `/api/pages/${notes._id}`, { content: [para("n1", `itself [[page:${notes._id}]] and [[page:${roadmap._id}]]`, { children: [para("n2", `[[page:${projects._id}]] [[page:gone]]`)] })] });

    const expected = {
      nodes: [[nodeId(projects), "osionos_pages", "Projects"], [nodeId(roadmap), "osionos_pages", "Roadmap"], [nodeId(notes), "osionos_pages", "Notes"]].sort(),
      edges: [[nodeId(roadmap), nodeId(projects), "parent"], [nodeId(notes), nodeId(roadmap), "link"], [nodeId(notes), nodeId(projects), "link"]].sort(),
    };
    for (const route of ["/api/graph/pages?scope=all", `/api/graph/pages?workspaceId=${workspaceId}`, "/api/graph/data?scope=account"]) {
      const answer = await call("GET", route);
      assert.equal(answer.status, 200, route);
      assert.deepEqual(shape(answer.body), expected, route);
    }
  });

  it("drops a link when its mention leaves the page, and an archived page with its edges", async () => {
    const { call, signIn, registry } = rig({ graph: true });
    await signIn();
    const workspaceId = registry.list()[0]._id;
    const make = async (body) => (await call("POST", "/api/pages", { workspaceId, ...body })).body;
    const target = await make({ title: "Target" });
    const source = await make({ title: "Source", content: [para("s1", `[[page:${target._id}]]`)] });
    assert.equal((await call("GET", "/api/graph/pages?scope=all")).body.edges.length, 1);
    await call("PATCH", `/api/pages/${source._id}`, { content: [para("s1", "no mention now")] });
    assert.deepEqual((await call("GET", "/api/graph/pages?scope=all")).body.edges, []);
    await call("PATCH", `/api/pages/${target._id}`, { archivedAt: new Date().toISOString() });
    assert.deepEqual(shape((await call("GET", "/api/graph/pages?scope=all")).body).nodes, [[nodeId(source), "osionos_pages", "Source"]]);
  });

  it("draws a page's relation and tag properties as the bridge does (EB5)", async () => {
    const { call, signIn, registry } = rig({ graph: true });
    await signIn();
    const workspaceId = registry.list()[0]._id;
    const make = async (body) => (await call("POST", "/api/pages", { workspaceId, ...body })).body;
    const spec = await make({ title: "Spec" });
    const task = await make({ title: "Task", properties: [
      { key: "tags", label: "Tags", type: "multi_select", value: ["urgent", "design"] },
      { key: "blocks", label: "Blocks", type: "relation", value: [spec._id] },
    ] });
    const graph = (await call("GET", "/api/graph/pages?scope=all")).body;
    assert.deepEqual(graph.nodes.filter((n) => n.resource === "tags").map((n) => n.pk).sort(), ["design", "urgent"]);
    assert.deepEqual(graph.edges.map((e) => [e.from, e.to, e.type]).sort(), [
      [nodeId(task), "osionos:tags:design", "tagged"], [nodeId(task), "osionos:tags:urgent", "tagged"], [nodeId(task), nodeId(spec), "relation"],
    ].sort());
  });

  it("keeps a page's first 256 mentions, and none whose id is not a page id's shape (EB1)", async () => {
    const { linksOf, MAX_LINKS } = await load("pageSummary.mjs");
    const flood = Array.from({ length: 400 }, (_, i) => `[[page:p-${i}]]`).join(" ");
    assert.equal(MAX_LINKS, 256);
    assert.deepEqual([...linksOf([para("a", flood)])], Array.from({ length: 256 }, (_, i) => `p-${i}`));
    assert.deepEqual([...linksOf([para("a", flood, { children: [para("b", "[[page:late]]")] })])].includes("late"), false);
    const huge = "x".repeat(129);
    assert.deepEqual([...linksOf([para("a", `[[page:${huge}]] [[page:a b]] [[page:../etc]] [[page:${"y".repeat(128)}]] [[page:ok_1-2]]`)])], ["y".repeat(128), "ok_1-2"]);
  });

  it("answers at most the link bound and says it truncated (EB2)", async () => {
    const { pageGraph } = await load("pageGraph.mjs");
    const page = (id) => ({ _id: id, title: id, visibility: "private", updatedAt: "2026-01-01T00:00:00.000Z" });
    const asked = [];
    const store = (ids, links) => ({ list: () => ids.map(page), links: (limit) => { asked.push(limit); return links.slice(0, limit); } });
    const stores = [store(["a", "b"], [{ source: "a", target: "b" }, { source: "b", target: "a" }]), store(["c"], [{ source: "c", target: "a" }, { source: "c", target: "b" }])];
    const whole = pageGraph(stores, codec.pagesToGraph, 4);
    assert.equal(whole.truncated, undefined);
    assert.equal(whole.edges.length, 4);
    asked.length = 0;
    const cut = pageGraph(stores, codec.pagesToGraph, 3);
    assert.equal(cut.truncated, true);
    assert.deepEqual(cut.edges.map((e) => [e.from, e.to]), [["osionos:osionos_pages:a", "osionos:osionos_pages:b"], ["osionos:osionos_pages:b", "osionos:osionos_pages:a"], ["osionos:osionos_pages:c", "osionos:osionos_pages:a"]]);
    assert.deepEqual(asked, [4, 2]);
  });

  it("builds an answer once while no page changes, and holds none once it is left alone (EB3)", async () => {
    const { graphAnswers } = await load("pageGraph.mjs");
    const page = (id) => ({ _id: id, title: id, visibility: "private", updatedAt: "2026-01-01T00:00:00.000Z" });
    let built = 0;
    const counting = (rows, links) => { built += 1; return codec.pagesToGraph(rows, links); };
    let listed = [page("a")];
    const store = { list: () => listed, links: () => [] };
    const answer = graphAnswers(counting, { keepMs: 40 });
    const first = answer([store]);
    assert.equal(JSON.parse(first).nodes.length, 1);
    assert.equal(answer([store]), first);
    assert.equal(built, 1);
    listed = [page("a"), page("b")];
    assert.equal(JSON.parse(answer([store])).nodes.length, 2);
    assert.equal(built, 2);
    const others = [page("c")];
    const other = { list: () => others, links: () => [] };
    assert.equal(JSON.parse(answer([store, other])).nodes.length, 3);
    assert.equal(built, 3);
    await new Promise((resolve) => setTimeout(resolve, 80));
    answer([store, other]);
    assert.equal(built, 4);
  });

  it("needs the session, refuses an unknown workspace, and is not served without the graph builder", async () => {
    const { call, signIn } = rig({ graph: true });
    assert.equal((await call("GET", "/api/graph/pages?scope=all")).status, 401);
    await signIn();
    assert.deepEqual(await call("GET", "/api/graph/pages?workspaceId=nope"), { status: 404, body: { error: "workspace_not_found" } });
    const bare = rig();
    await bare.signIn();
    assert.deepEqual(await bare.call("GET", "/api/graph/pages?scope=all"), { status: 404, body: { error: "not_served" } });
  });
});

// groot pins the app to its live main, which may predate the table (osionos b98d01a9b).
const ROUTE_TABLE = path.join(__dirname, "..", "..", "osionos", "app", "src", "shared", "api", "localFilesRoutes.json");
describe("the app's route table (F10)", () => {
  it("lists exactly the routes this API serves", { skip: !fs.existsSync(ROUTE_TABLE) && "app checkout predates localFilesRoutes.json" }, () => {
    const table = ROUTE_TABLE;
    const { registry, session } = rig();
    // Where a router ships (Linux files edition), /api/databases and /api/systems are served too.
    // The saved-view routes stay unlisted on purpose: listing them would switch on the app's own
    // object-database sync (liveViews.mjs).
    const routes = createLocalApi({ session, registry, databases: {}, systems: {}, serve: async () => null, ai: { provider: {} }, integrations: {}, composio: {}, viewsFile: "unused", appsFiles: { file: "unused", installedFile: "unused" }, rules: {}, pagesToGraph: () => ({}), boards: createLocalBoards({ registry, contract: codec.boardContract }) }).routes;
    // These ship in the app and here in separate repositories; either order of landing passes.
    const EITHER_ORDER = [
      "GET /api/marketplace/apps", "POST /api/marketplace/apps", "GET /api/marketplace/apps/:id",
      "PATCH /api/marketplace/apps/:id", "DELETE /api/marketplace/apps/:id",
      "GET /api/marketplace/installed", "POST /api/marketplace/installed",
      "GET /api/graph/pages", "GET /api/graph/data",
      "POST /api/whiteboard/token", "GET /api/whiteboard/v1/boards", "POST /api/whiteboard/v1/boards", "GET /api/whiteboard/v1/boards/:slug", "PUT /api/whiteboard/v1/boards/:slug",
      "DELETE /api/whiteboard/v1/boards/:slug", "GET /api/whiteboard/v1/boards/:slug/thumbnail", "PUT /api/whiteboard/v1/boards/:slug/thumbnail",
      "POST /api/databases/folder", "GET /api/databases/:id/probe", "GET /api/databases/:id/changes", "POST /api/ai/local/guess", "GET /api/ai/local/guess/settings", "PUT /api/ai/local/guess/settings",
      "GET /api/integrations/pieces", "GET /api/integrations/connections", "POST /api/integrations/connections", "DELETE /api/integrations/connections/:id", "POST /api/integrations/run", "POST /api/integrations/options",
      "GET /api/integrations/composio", "POST /api/integrations/composio", "DELETE /api/integrations/composio", "POST /api/integrations/composio/search", "POST /api/integrations/composio/connect-app", "POST /api/integrations/composio/run"];
    const listed = [...new Set([...JSON.parse(fs.readFileSync(table, "utf8")), ...EITHER_ORDER])];
    assert.deepEqual([...routes].filter((r) => !listed.includes(r)).sort(), ["GET /api/object-databases", "POST /api/object-databases"]);
    assert.deepEqual(listed.filter((r) => !routes.includes(r)), []);
  });
});
