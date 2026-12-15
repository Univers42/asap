// A files frame scoped to one machine (ruling machines-ssh MS26): the app frames
// app://files/index.html?machine=<id>, main serves and pins that page like the bare one, and the
// page's hello names the machine. A hello naming anything but a stored ssh system is a bad shape.
const { describe, it, beforeEach } = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const { resolveAppRequest } = require("../desktop-app-protocol");
const { isAllowedSubframeUrl } = require("../desktop-guards");
const { filesFrameKey } = require("../desktop-files-host");

const native = path.join(__dirname, "..", "native");
const MACHINE = "0b6c2f1e-4a7d-4c3b-9f21-6d8e5a4b3c2d";
const PAGE = `app://files/index.html?machine=${MACHINE}`;

function post(body) {
  const request = new Request("app://files/api/fs", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  Object.defineProperty(request, "initiatorOrigin", { value: "app://files" });
  return request;
}

describe("main serves and pins the machine's files page (MS26)", () => {
  it("frames the page with one lowercase machine id", () => {
    assert.equal(isAllowedSubframeUrl(PAGE, { filesFrame: true }), true);
    assert.equal(isAllowedSubframeUrl(PAGE), false);
  });
  for (const url of [`${PAGE}&x=1`, `${PAGE}#x`, PAGE.toUpperCase().replace("APP://FILES/INDEX.HTML", "app://files/index.html"), "app://files/index.html?machine=", "app://files/index.html?machine=x", `app://files/index.html?view=file&machine=${MACHINE}`, `app://files/./index.html?machine=${MACHINE}`]) {
    it(`refuses ${url}`, () => assert.equal(isAllowedSubframeUrl(url, { filesFrame: true }), false));
  }
  it("names the scoped frame like the bare one", () => {
    const mainFrame = { name: "top" };
    const frame = { processId: 4, routingId: 9, origin: "app://files", url: PAGE, parent: mainFrame };
    assert.equal(filesFrameKey("4:9", { fromId: () => frame, mainFrame }), "4:9");
  });
  it("serves the same editor page for the query URL", () => {
    const rendererDir = "/opt/osionos/renderer";
    const isFile = (file) => file === path.join(rendererDir, "editor/index.html");
    assert.deepEqual(resolveAppRequest(PAGE, { rendererDir, isFile, hasFilesHost: true }), { status: 200, file: path.join(rendererDir, "editor/index.html"), policy: "files" });
  });
});

describe("hello names the session's machine (MS26)", { skip: process.platform === "win32" && "Windows is off this round (LF23)" }, () => {
  let createFsApi, createFsSessions, asked;
  const roots = { list: async () => [], resolve: async () => null, access: async () => null };
  // A dispatcher that answers `roots` with the scope the session remembers.
  const machines = () => ({
    scope: (machine) => { asked.push(machine); return machine === MACHINE; },
    open() {},
    close() {},
    route: (session, request) => (request.op === "roots" ? Promise.resolve({ ok: true, scope: session.scope }) : null),
  });
  const open = (extra = {}) => {
    const sessions = createFsSessions({ roots, chooseFolder: async () => null, isFocused: () => true, isLive: () => true, ...extra });
    return createFsApi({ sessions, frameOf: () => "7:3", log: () => {} });
  };
  const answer = async (api, body) => {
    const response = await api.handle(post(body));
    return { status: response.status, body: await response.json() };
  };

  beforeEach(async () => {
    ({ createFsApi } = await import(pathToFileURL(path.join(native, "hostFsApi.mjs")).href));
    ({ createFsSessions } = await import(pathToFileURL(path.join(native, "hostFsSessions.mjs")).href));
    asked = [];
  });

  it("opens a session scoped to a stored ssh system", async () => {
    const api = open({ machines });
    const hello = await answer(api, { op: "hello", machine: MACHINE });
    assert.equal(hello.status, 200);
    assert.match(hello.body.session, /^[0-9a-f]{32}$/);
    assert.deepEqual(asked, [MACHINE]);
    assert.deepEqual((await answer(api, { op: "roots", session: hello.body.session })).body, { ok: true, scope: MACHINE });
  });

  it("leaves the unscoped hello unchanged", async () => {
    const api = open({ machines });
    const hello = await answer(api, { op: "hello" });
    assert.equal(hello.status, 200);
    assert.deepEqual(asked, []);
    assert.deepEqual((await answer(api, { op: "roots", session: hello.body.session })).body, { ok: true, scope: null });
  });

  it("answers the bad shape for an unknown machine, a non-id and an extra key", async () => {
    const api = open({ machines });
    const other = "1b6c2f1e-4a7d-4c3b-9f21-6d8e5a4b3c2d";
    for (const body of [{ op: "hello", machine: other }, { op: "hello", machine: "x" }, { op: "hello", machine: MACHINE.toUpperCase() }, { op: "hello", machine: MACHINE, x: 1 }, { op: "hello", machine: null }]) {
      assert.deepEqual(await answer(api, body), { status: 400, body: { error: "shape" } }, JSON.stringify(body));
    }
    assert.deepEqual(asked, [other]);
  });

  it("counts machine tree frames under their own cap, so 16 of them leave all 16 pane frames free (F16)", () => {
    const sessions = createFsSessions({ roots, chooseFolder: async () => null, isFocused: () => true, isLive: () => true, machines });
    for (let frame = 1; frame <= 16; frame += 1) assert.match(sessions.hello(`3:${frame}`, MACHINE), /^[0-9a-f]{32}$/);
    assert.throws(() => sessions.hello("3:17", MACHINE), { status: 429 });
    for (let frame = 1; frame <= 16; frame += 1) assert.match(sessions.hello(`2:${frame}`), /^[0-9a-f]{32}$/);
    assert.throws(() => sessions.hello("2:17"), { status: 429 });
    for (let count = 1; count < 4; count += 1) assert.ok(sessions.hello("3:1", MACHINE) && sessions.hello("2:1"));
    assert.throws(() => sessions.hello("3:1", MACHINE), { status: 429 });
    assert.equal(asked.length, 16 + 3);
  });

  it("answers the bad shape for a machine where machines are off", async () => {
    assert.deepEqual(await answer(open(), { op: "hello", machine: MACHINE }), { status: 400, body: { error: "shape" } });
  });
});
