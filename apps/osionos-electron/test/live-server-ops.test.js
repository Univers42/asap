// The live server's ops through the real API and sessions (ADR 0122, ruling HL28-HL30, HL34): shapes,
// the broad-root refusal, main's box on every start, the URL opened after the yes, a root's own list,
// and a removed root stopping its servers.
const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const net = require("node:net");
const os = require("node:os");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const { post, ID_A } = require("./support/git-world.js");

const native = path.join(__dirname, "..", "native");
const load = (file) => import(pathToFileURL(path.join(native, file)).href);

const refusedAt = (url) => new Promise((resolve) => {
  const socket = net.connect(Number(new URL(url).port), "127.0.0.1");
  socket.on("connect", () => { socket.destroy(); resolve(false); });
  socket.on("error", () => resolve(true));
});

/** options: answer (the box's yes), home ((served dir) => the home folder main reads), platform. */
async function serveWorld(t, options = {}) {
  const { createFsApi } = await load("hostFsApi.mjs");
  const { createFsSessions } = await load("hostFsSessions.mjs");
  const { createServeOps } = await load("hostFsServe.mjs");
  const scratch = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "serve-world-")));
  t.after(() => fs.rmSync(scratch, { recursive: true, force: true }));
  const dir = path.join(scratch, "site");
  fs.mkdirSync(dir);
  fs.writeFileSync(path.join(dir, "index.html"), "<h1>site</h1>");
  const world = { dir, boxes: [], opened: [], answer: options.answer ?? true, clock: 0 };
  const roots = {
    list: async () => [],
    resolve: async (id) => (id === ID_A ? world.dir : null),
    describe: async (id) => (id === ID_A ? { id, label: "site", path: world.dir } : null),
    access: async (id) => (id === ID_A ? { real: world.dir, allowEdits: false } : null),
    remove: async () => true,
  };
  let ops = null;
  const sessions = createFsSessions({
    roots, chooseFolder: async () => null, isFocused: () => true, isLive: () => true, now: () => world.clock,
    serve: (deps) => (ops = createServeOps({
      ...deps, home: options.home ? options.home(dir) : path.join(scratch, "home"), platform: options.platform ?? "linux",
      confirmServe: async (box) => { world.boxes.push(box); return world.answer; },
      openUrl: async (url) => { world.opened.push(url); },
    })),
  });
  t.after(() => ops?.stopAll());
  const api = createFsApi({ sessions, frameOf: () => "7:3", log: () => {} });
  world.ask = async (body) => {
    const response = await api.handle(post(body));
    return { status: response.status, body: await response.json() };
  };
  world.session = (await world.ask({ op: "hello" })).body.session;
  world.op = async (body) => (await world.ask({ session: world.session, root: ID_A, ...body })).body;
  return world;
}

describe("live server ops (ADR 0122)", { skip: process.platform === "win32" && "the served folder test tree uses POSIX names" }, () => {
  it("refuses a bad shape before any box (shapes)", async (t) => {
    const world = await serveWorld(t);
    for (const bad of [
      { op: "serveStart", path: "/" }, { op: "serves", id: 1 }, { op: "serveStop" }, { op: "serveStop", id: "1" },
      { op: "serveStop", id: 0 }, { op: "serveOpen", id: 1.5 }, { op: "serveOpen", id: 1, url: "http://evil.example/" },
    ]) {
      assert.equal((await world.ask({ session: world.session, root: ID_A, ...bad })).status, 400, JSON.stringify(bad));
    }
    assert.deepEqual(world.boxes, []);
  });

  it("asks on every start, opens the URL after a yes, and lists the root's servers (HL29, HL34)", async (t) => {
    const world = await serveWorld(t);
    const started = await world.op({ op: "serveStart" });
    assert.equal(started.ok, true);
    assert.match(started.url, /^http:\/\/127\.0\.0\.1:\d+\/p[a-z2-7]{26}\/$/);
    assert.deepEqual(world.boxes, [{ name: "site", path: world.dir }]);
    assert.deepEqual(world.opened, [started.url]);
    const again = await world.op({ op: "serveStart" });
    assert.equal(world.boxes.length, 2, "a second start asks again");
    const listed = await world.op({ op: "serves" });
    assert.deepEqual(listed.servers.map((one) => one.url), [started.url, again.url]);
    assert.deepEqual(await world.op({ op: "serveOpen", id: started.id }), { ok: true });
    assert.deepEqual(world.opened, [started.url, again.url, started.url]);
    assert.deepEqual(await world.op({ op: "serveStop", id: started.id }), { ok: true });
    assert.equal(await refusedAt(started.url), true);
    assert.deepEqual((await world.op({ op: "serves" })).servers.map((one) => one.id), [again.id]);
    assert.equal((await world.op({ op: "serveStop", id: started.id })).error, "NotFound");
  });

  it("starts nothing on Cancel (HL29)", async (t) => {
    const world = await serveWorld(t, { answer: false });
    assert.deepEqual(await world.op({ op: "serveStart" }), { error: "PermissionDenied", why: "declined" });
    assert.deepEqual([world.opened, (await world.op({ op: "serves" })).servers], [[], []]);
  });

  it("refuses a broad root before the box (HL28)", async (t) => {
    const { isBroadRoot } = await load("hostFsServe.mjs");
    const home = "/home/ada";
    for (const broad of ["/", "/home", home, `${home}/Documents`, `${home}/Downloads`, `${home}/Desktop`]) assert.equal(isBroadRoot(broad, home, "linux"), true, broad);
    for (const narrow of [`${home}/site`, `${home}/Documents/site`, `${home}/Documentsite`, "/srv/www"]) assert.equal(isBroadRoot(narrow, home, "linux"), false, narrow);
    assert.equal(isBroadRoot("/Users/Ada/documents", "/Users/Ada", "darwin"), true, "case-folded off Linux");
    assert.equal(isBroadRoot("/Users/Ada/Documents", "/Users/Ada", "linux"), true);
    const asHome = await serveWorld(t, { home: (dir) => dir });
    const aboveHome = await serveWorld(t, { home: (dir) => path.join(dir, "me") });
    for (const world of [asHome, aboveHome]) assert.deepEqual(await world.op({ op: "serveStart" }), { error: "PermissionDenied", why: "broad" });
    assert.deepEqual([asHome.boxes, aboveHome.boxes], [[], []]);
  });

  it("starts nothing on Windows, where no browser was measured (HL20)", async (t) => {
    const world = await serveWorld(t, { platform: "win32" });
    assert.deepEqual(await world.op({ op: "serveStart" }), { error: "Unsupported", why: "platform" });
    assert.deepEqual(world.boxes, []);
  });

  it("refuses a fifth server with limit (HL30)", async (t) => {
    const world = await serveWorld(t);
    // Three boxes per 10 s at most (SESSION_LIMITS.picks): the clock moves past the window each time.
    for (let at = 0; at < 4; at += 1) {
      world.clock += 10_000;
      assert.equal((await world.op({ op: "serveStart" })).ok, true);
    }
    world.clock += 10_000;
    assert.deepEqual(await world.op({ op: "serveStart" }), { error: "NoSpace", why: "limit" });
    assert.equal(world.boxes.length, 4, "no box for a start that cannot run");
  });

  it("stops a root's servers when the root is removed (HL30)", async (t) => {
    const world = await serveWorld(t);
    const started = await world.op({ op: "serveStart" });
    assert.deepEqual(await world.op({ op: "removeRoot" }), { ok: true });
    assert.equal(await refusedAt(started.url), true);
  });

  it("tells the frames once per burst that the list changed (HL34)", async (t) => {
    const world = await serveWorld(t);
    const started = await world.op({ op: "serveStart" });
    for (let at = 0; at < 5; at += 1) await fetch(started.url);
    await new Promise((resolve) => { setTimeout(resolve, 400); });
    const { events } = (await world.ask({ session: world.session, op: "events", after: 0 })).body;
    const told = events.filter((event) => event.op === "serves");
    assert.ok(told.length >= 1 && told.length <= 2, `${told.length} serves events`);
  });
});
