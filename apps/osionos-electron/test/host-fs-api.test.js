// The gate in front of app://files/api/fs (ADR 0098 LF3): POST only, JSON only, from the files
// origin and a files frame of the main window only, a body capped on the bytes that arrive, no CORS header
// on any answer, and an events long-poll that ends by its deadline or its stream's cancel (U2).
const { describe, it, beforeEach, afterEach } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { pathToFileURL } = require("node:url");

const native = path.join(__dirname, "..", "native");
const URL_API = "app://files/api/fs";
const ID_A = "a".repeat(16);

function post(body, { headers = {}, initiator = "app://files", method = "POST" } = {}) {
  const init = { method, headers: { "content-type": "application/json", ...headers } };
  if (body !== undefined && method !== "GET") init.body = typeof body === "string" ? body : JSON.stringify(body);
  const request = new Request(URL_API, init);
  Object.defineProperty(request, "initiatorOrigin", { value: initiator });
  return request;
}

function streamed(bytes) {
  let sent = 0;
  const body = new ReadableStream({
    pull(ctrl) {
      if (sent >= bytes) return ctrl.close();
      const size = Math.min(64 * 1024, bytes - sent);
      sent += size;
      ctrl.enqueue(new Uint8Array(size).fill(0x20));
    },
  });
  const request = new Request(URL_API, { method: "POST", headers: { "content-type": "application/json" }, body, duplex: "half" });
  Object.defineProperty(request, "initiatorOrigin", { value: "app://files" });
  return request;
}

const corsHeaders = (response) => [...response.headers.keys()].filter((name) => name.startsWith("access-control-"));

describe("hostFsApi (ADR 0098 LF3 LF4)", { skip: process.platform === "win32" && "Windows is off this round (LF23)" }, () => {
  let createFsApi, createFsSessions, api, sessions, frame, refusals, performed, dir;
  const open = (extra = {}) => createFsApi({ sessions, frameOf: () => frame, log: (reason) => refusals.push(reason), ...extra });

  beforeEach(async () => {
    ({ createFsApi } = await import(pathToFileURL(path.join(native, "hostFsApi.mjs")).href));
    ({ createFsSessions } = await import(pathToFileURL(path.join(native, "hostFsSessions.mjs")).href));
    dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "host-fs-api-")));
    fs.writeFileSync(path.join(dir, "a.md"), "# a");
    performed = [];
    const roots = { list: async () => [{ id: ID_A, label: "~/a", missing: false, allowEdits: false }], resolve: async (id) => (id === ID_A ? dir : null), access: async (id) => (id === ID_A ? { real: dir, allowEdits: false } : null), add: async () => null, remove: async () => true, describe: async (id) => (id === ID_A ? { label: "~/a", path: dir, allowEdits: false } : null), makeReadOnly: async () => {} };
    sessions = createFsSessions({ roots, chooseFolder: async () => null, isFocused: () => true, isLive: () => true });
    const call = sessions.call;
    // Records an op only once the sessions served it, not when a refusal reached them.
    sessions.call = (...args) => call(...args).then((answer) => { performed.push(args[2].op); return answer; });
    frame = "7:3";
    refusals = [];
    api = open();
  });

  afterEach(() => { if (dir) fs.rmSync(dir, { recursive: true, force: true }); });

  const hello = async () => (await (await api.handle(post({ op: "hello" }))).json()).session;

  it("accepts only a single literal file and no page approval for permission changes", async () => {
    const session = await hello();
    const ops = ["unlockable", "makeFileWritable", "makeFileReadOnly", "chainCheck", "dismissChain"];
    for (const op of ops) {
      const call = { session, op, root: ID_A, rel: "a.md" };
      assert.equal((await api.handle(post(call))).status, 200);
      for (const extra of [{ yes: true }, { recursive: true }, { mode: 420 }, { root: [] },
        ...["", "../a", ["a"]].map((rel) => ({ rel }))]) {
        assert.equal((await api.handle(post({ ...call, ...extra }))).status, 400);
      }
      // Main never expands a glob: `[`, `*` and `{` are part of a real file's name.
      assert.equal((await api.handle(post({ ...call, rel: "notes [draft] *{1}.md" }))).status, 200);
    }
    assert.deepEqual(performed, ops.flatMap((op) => [op, op]));
  });

  it("mints a session for the files frame and serves an op with it", async () => {
    const session = await hello();
    assert.match(session, /^[a-f0-9]{32}$/);
    const response = await api.handle(post({ op: "list", session, root: ID_A, rel: "" }));
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("content-type"), "application/json");
    assert.deepEqual((await response.json()).entries, [{ name: "a.md", kind: "file" }]);
  });

  it("refuses OPTIONS with 403 and any other method with 405, running no op (LF3)", async () => {
    const session = await hello();
    const options = await api.handle(post(undefined, { method: "OPTIONS", headers: { "access-control-request-method": "POST" } }));
    assert.equal(options.status, 403);
    for (const method of ["GET", "PUT", "DELETE"]) {
      assert.equal((await api.handle(post({ op: "roots", session }, { method }))).status, 405);
    }
    assert.deepEqual(performed, []);
    assert.ok(refusals.length >= 4);
  });

  it("refuses a foreign Origin, a foreign initiator, and a frame that is not the files frame (LF3 LF4)", async () => {
    const session = await hello();
    const body = { op: "roots", session };
    assert.equal((await api.handle(post(body, { headers: { origin: "app://osionos" } }))).status, 403);
    assert.equal((await api.handle(post(body, { headers: { origin: "null" } }))).status, 403);
    assert.equal((await api.handle(post(body, { initiator: "app://osionos" }))).status, 403);
    frame = null;
    assert.equal((await api.handle(post(body))).status, 403);
    frame = "7:4";
    assert.equal((await api.handle(post(body))).status, 403);
    assert.deepEqual(performed, []);
  });

  it("refuses anything but JSON with 415 (LF3)", async () => {
    const session = await hello();
    for (const type of ["text/plain", "application/x-www-form-urlencoded", "multipart/form-data; boundary=x"]) {
      const response = await api.handle(post(JSON.stringify({ op: "roots", session }), { headers: { "content-type": type } }));
      assert.equal(response.status, 415);
    }
    assert.deepEqual(performed, []);
  });

  it("refuses a body past 1 MiB on the bytes that arrive, with no length header to trust (LF3)", async () => {
    const response = await api.handle(streamed(1024 * 1024 + 1));
    assert.equal(response.status, 413);
    assert.equal((await api.handle(streamed(1024))).status, 400);
  });

  it("refuses bad JSON, an unknown op, extra keys and a bad session with 400", async () => {
    const session = await hello();
    const bad = ["{", { op: "nope", session }, { op: "roots", session, extra: 1 }, { op: "list", session, root: ID_A, rel: "../x" }, { op: "roots", session: "x" }, { op: "hello", session }, ["roots"]];
    for (const body of bad) assert.equal((await api.handle(post(body))).status, 400, JSON.stringify(body));
    assert.deepEqual(performed, []);
  });

  it("takes Make read-only with exactly a root, and nothing else (MW38)", async () => {
    const session = await hello();
    assert.equal((await api.handle(post({ op: "makeReadOnly", session, root: ID_A, rel: "" }))).status, 400);
    assert.equal((await api.handle(post({ op: "makeReadOnly", session, root: "x" }))).status, 400);
    assert.deepEqual(performed, []);
    const response = await api.handle(post({ op: "makeReadOnly", session, root: ID_A }));
    assert.deepEqual(await response.json(), { ok: true, allowEdits: false });
    assert.deepEqual(performed, ["makeReadOnly"]);
  });

  it("answers a new folder ReadOnly when its shape is right", async () => {
    const session = await hello();
    const response = await api.handle(post({ op: "mkdir", session, root: ID_A, rel: "new" }));
    assert.deepEqual(await response.json(), { error: "ReadOnly" });
    assert.equal(fs.existsSync(path.join(dir, "new")), false);
  });

  it("LF65 takes a move of exactly root, rel and toDir, toDir \"\" for the top, and nothing else", async () => {
    const session = await hello();
    const bad = [
      { op: "move", session, root: ID_A, rel: "a" }, { op: "move", session, root: ID_A, rel: "a", toDir: "b", name: "c" },
      { op: "move", session, root: ID_A, rel: "", toDir: "b" }, { op: "move", session, root: ID_A, rel: "a/..", toDir: "b" },
      { op: "move", session, root: ID_A, rel: "a", toDir: "." }, { op: "move", session, root: ID_A, rel: "a", toDir: 1 },
    ];
    for (const body of bad) assert.equal((await api.handle(post(body))).status, 400, JSON.stringify(body));
    for (const toDir of ["b", ""]) {
      const response = await api.handle(post({ op: "move", session, root: ID_A, rel: "a", toDir }));
      assert.deepEqual(await response.json(), { error: "ReadOnly" }, toDir);
    }
  });

  it("MW21 takes a clip of root, rel and a mode, a paste of root and toDir only, a duplicate of root and rel", async () => {
    const session = await hello();
    const bad = [
      { op: "clip", session, root: ID_A, rel: "a" }, { op: "clip", session, root: ID_A, rel: "a", mode: 1 },
      { op: "clip", session, root: ID_A, rel: "a/..", mode: "copy" }, { op: "clip", session, root: ID_A, rel: "a", mode: "copy", toDir: "" },
      { op: "paste", session, root: ID_A }, { op: "paste", session, root: ID_A, toDir: "", rel: "a" },
      { op: "paste", session, root: ID_A, toDir: "." }, { op: "duplicate", session, root: ID_A, rel: "" },
      { op: "duplicate", session, root: ID_A, rel: "a", toDir: "" },
    ];
    for (const body of bad) assert.equal((await api.handle(post(body))).status, 400, JSON.stringify(body));
    const good = [
      { op: "clip", session, root: ID_A, rel: "a", mode: "copy" }, { op: "paste", session, root: ID_A, toDir: "" },
      { op: "duplicate", session, root: ID_A, rel: "a" },
    ];
    for (const body of good) assert.equal((await api.handle(post(body))).status, 200, JSON.stringify(body));
  });

  it("MW69/MW70 takes a dragBegin of nonce, root and rel, a dragRevoke of a token, a dropTransfer of token, root, toDir and mode", async () => {
    const session = await hello();
    const token = "0".repeat(32);
    const bad = [
      { op: "dragBegin", session, nonce: token, root: ID_A }, { op: "dragBegin", session, nonce: 1, root: ID_A, rel: "a" },
      { op: "dragBegin", session, nonce: token, root: ID_A, rel: "" }, { op: "dragBegin", session, nonce: token, root: ID_A, rel: "a", mode: "cut" },
      { op: "dragRevoke", session }, { op: "dragRevoke", session, token, root: ID_A }, { op: "dragRevoke", session, token: 1 },
      { op: "dropTransfer", session, token, root: ID_A, toDir: "" }, { op: "dropTransfer", session, token, root: ID_A, toDir: ".", mode: "cut" },
      { op: "dropTransfer", session, token, root: ID_A, toDir: "", mode: "cut", rel: "a" }, { op: "dropTransfer", session, root: ID_A, toDir: "", mode: "cut" },
    ];
    for (const body of bad) assert.equal((await api.handle(post(body)).then((r) => r.status)), 400, JSON.stringify(body));
    const good = [
      { op: "dragBegin", session, nonce: token, root: ID_A, rel: "a" }, { op: "dragRevoke", session, token },
      { op: "dropTransfer", session, token, root: ID_A, toDir: "", mode: "move" },
    ];
    for (const body of good) assert.equal((await api.handle(post(body))).status, 200, JSON.stringify(body));
  });

  // The arm gate is retired (ruling 2026-12-15): windowFocus is refused like any unknown op.
  it("refuses windowFocus with 400 shape, like any unknown op, running nothing", async () => {
    const session = await hello();
    const response = await api.handle(post({ op: "windowFocus", session }));
    assert.equal(response.status, 400);
    assert.deepEqual(await response.json(), { error: "shape" });
    assert.deepEqual(performed, []);
  });

  it("takes a menu of known ids and a known reason only, and answers Unsupported with no popup wired", async () => {
    const session = await hello();
    const bad = [
      { op: "menu", session, items: [{ id: "open", disabled: false }] },
      { op: "menu", session, items: [{ id: "open", disabled: false, label: "x" }], held: null },
      { op: "menu", session, items: [{ id: "rm -rf", disabled: false }], held: null },
      { op: "menu", session, items: [{ id: "open", disabled: false }], held: "Say this" },
    ];
    for (const body of bad) assert.equal((await api.handle(post(body))).status, 400, JSON.stringify(body));
    assert.deepEqual(performed, []);
    const response = await api.handle(post({ op: "menu", session, items: [{ id: "open", disabled: false }], held: null }));
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { error: "Unsupported" });
  });

  it("puts no Access-Control-Allow-* header on any answer (LF3)", async () => {
    const session = await hello();
    const answers = await Promise.all([
      api.handle(post({ op: "hello" })), api.handle(post({ op: "roots", session })),
      api.handle(post(undefined, { method: "OPTIONS" })), api.handle(post({}, { method: "GET" })),
      api.handle(post("{}", { headers: { "content-type": "text/plain" } })), api.handle(post({ op: "roots", session: "0".repeat(32) })),
    ]);
    for (const response of answers) assert.deepEqual(corsHeaders(response), []);
  });

  it("answers events at once when some are pending, else streams them when one arrives", async () => {
    const session = await hello();
    const { watch } = await (await api.handle(post({ op: "watch", session, root: ID_A, rel: "" }))).json();
    assert.equal(typeof watch, "number");
    const pending = await api.handle(post({ op: "events", session, after: 0 }));
    assert.equal(pending.status, 200);
    await api.handle(post({ op: "removeRoot", session, root: ID_A }));
    const answer = await pending.json();
    assert.equal(answer.ok, true);
    assert.deepEqual(answer.events.map((event) => event.op), ["roots"]);
    const again = await (await api.handle(post({ op: "events", session, after: 0 }))).json();
    assert.deepEqual(again.events.map((event) => event.op), ["roots"]);
  });

  it("ends a quiet poll at its deadline with no events (U2)", async () => {
    api = open({ pollMs: 20 });
    const session = await hello();
    const answer = await (await api.handle(post({ op: "events", session, after: 0 }))).json();
    assert.deepEqual(answer, { ok: true, events: [], next: 0 });
  });

  it("stops waiting when the stream is cancelled, the only sign of a gone frame (U2)", async () => {
    const session = await hello();
    const wait = sessions.wait;
    let unsubscribed = 0;
    sessions.wait = (...args) => { const stop = wait(...args); return () => { unsubscribed += 1; stop(); }; };
    const response = await api.handle(post({ op: "events", session, after: 0 }));
    await response.body.cancel();
    assert.equal(unsubscribed, 1);
  });
});
