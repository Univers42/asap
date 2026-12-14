// The files frame's preview op (ADR 0112 LP11, LP12, LP16): the frame names root + rel, main resolves the
// realpath inside the granted root and mints a token for the file's folder; the answer is the URL and
// never the folder's path. A machine root, a non-previewable entry and a build with no web tab refuse.
const { describe, it, beforeEach } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { MACHINE, setup, addNotes } = require("./support/machine-fs-world.js");

const native = path.join(__dirname, "..", "native");
const ID_A = "a".repeat(16);
const URL_OF = (name) => `asap-preview://p${"a".repeat(26)}/${encodeURIComponent(name)}`;

function post(body, { initiator = "app://files", method = "POST" } = {}) {
  const init = { method, headers: { "content-type": "application/json" } };
  if (method !== "GET") init.body = JSON.stringify(body);
  const request = new Request("app://files/api/fs", init);
  Object.defineProperty(request, "initiatorOrigin", { value: initiator });
  return request;
}

async function localWorld(dir, preview) {
  const { createFsApi } = await import(path.join(native, "hostFsApi.mjs"));
  const { createFsSessions } = await import(path.join(native, "hostFsSessions.mjs"));
  const roots = { list: async () => [], resolve: async (id) => (id === ID_A ? dir : null), remove: async () => true };
  const host = { copyText: () => {}, reveal: () => {}, openTerminal: async () => true, ...(preview === undefined ? {} : { preview }) };
  const sessions = createFsSessions({ roots, chooseFolder: async () => null, isFocused: () => true, isLive: () => true, host });
  const api = createFsApi({ sessions, frameOf: () => "7:3", log: () => {} });
  const ask = async (body, options) => {
    const response = await api.handle(post(body, options));
    return { status: response.status, body: await response.json() };
  };
  return { ask, session: (await ask({ op: "hello" })).body.session };
}

describe("the preview op (ADR 0112)", { skip: process.platform === "win32" && "Windows is off this round (LF23)" }, () => {
  let dir, minted;
  const preview = (folder, name) => { minted.push([folder, name]); return URL_OF(name); };
  beforeEach(() => {
    dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "host-fs-preview-")));
    fs.mkdirSync(path.join(dir, "site"));
    for (const name of ["index.html", "Page.HTM", "doc.pdf", "notes.md"]) fs.writeFileSync(path.join(dir, "site", name), "x");
    fs.mkdirSync(path.join(dir, "folder.html"));
    fs.mkdirSync(path.join(dir, ".git"));
    fs.writeFileSync(path.join(dir, ".git", "x.html"), "x");
    minted = [];
  });

  it("mints for an .html, .htm or .pdf file in its folder and answers only the URL (LP11)", async () => {
    const { ask, session } = await localWorld(dir, preview);
    for (const name of ["index.html", "Page.HTM", "doc.pdf"]) {
      const answer = await ask({ op: "preview", session, root: ID_A, rel: `site/${name}` });
      assert.deepEqual(answer, { status: 200, body: { ok: true, url: URL_OF(name) } });
      assert.ok(!JSON.stringify(answer.body).includes(dir));
    }
    const site = path.join(dir, "site");
    assert.deepEqual(minted, [[site, "index.html"], [site, "Page.HTM"], [site, "doc.pdf"]]);
  });

  it("mints the realpath's folder for a link inside the root, and refuses a link out (LP12)", async () => {
    fs.symlinkSync(path.join(dir, "site", "index.html"), path.join(dir, "top.html"));
    const outside = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "host-fs-preview-out-")));
    fs.writeFileSync(path.join(outside, "x.html"), "x");
    fs.symlinkSync(path.join(outside, "x.html"), path.join(dir, "out.html"));
    const { ask, session } = await localWorld(dir, preview);
    assert.deepEqual((await ask({ op: "preview", session, root: ID_A, rel: "top.html" })).body, { ok: true, url: URL_OF("index.html") });
    assert.deepEqual((await ask({ op: "preview", session, root: ID_A, rel: "out.html" })).body, { error: "PermissionDenied" });
    assert.deepEqual((await ask({ op: "preview", session, root: ID_A, rel: ".git/x.html" })).body, { error: "PermissionDenied", why: "git" });
    assert.deepEqual(minted, [[path.join(dir, "site"), "index.html"]]);
  });

  it("refuses another type, a folder named .html, a missing file and an unknown root", async () => {
    const { ask, session } = await localWorld(dir, preview);
    const notPreviewable = { error: "Unsupported", why: "not-previewable" };
    assert.deepEqual((await ask({ op: "preview", session, root: ID_A, rel: "site/notes.md" })).body, notPreviewable);
    assert.deepEqual((await ask({ op: "preview", session, root: ID_A, rel: "folder.html" })).body, notPreviewable);
    assert.deepEqual((await ask({ op: "preview", session, root: ID_A, rel: "" })).body, notPreviewable);
    assert.equal((await ask({ op: "preview", session, root: ID_A, rel: "site/gone.html" })).body.error, "NotFound");
    assert.deepEqual((await ask({ op: "preview", session, root: "b".repeat(16), rel: "site/index.html" })).body, { error: "PermissionDenied" });
    assert.deepEqual(minted, []);
  });

  it("refuses a bad shape, GET and another frame before minting (LP16)", async () => {
    const { ask, session } = await localWorld(dir, preview);
    const body = { op: "preview", session, root: ID_A, rel: "site/index.html" };
    assert.equal((await ask(body, { method: "GET" })).status, 405);
    assert.equal((await ask(body, { initiator: "app://osionos" })).status, 403);
    assert.equal((await ask({ ...body, rel: "../x.html" })).status, 400);
    assert.equal((await ask({ ...body, path: "/etc/x.html" })).status, 400);
    assert.deepEqual(minted, []);
  });

  it("answers no-web-tab when the build has no web tab or main mints nothing", async () => {
    for (const dep of [undefined, () => null]) {
      const { ask, session } = await localWorld(dir, dep);
      const answer = await ask({ op: "preview", session, root: ID_A, rel: "site/index.html" });
      assert.deepEqual(answer.body, { error: "Unsupported", why: "no-web-tab" });
    }
  });
});

describe("the preview op on a machine root", { skip: process.platform === "win32" && "Windows is off this round (LF23)" }, () => {
  // A local session never reaches the op: the machine's root is outside its scope (MW71).
  it("refuses with machine-root from the machine's session and NotFound from a local one, minting nothing", async (t) => {
    const minted = [];
    const machine = await setup(t, { host: { copyText: () => {}, preview: (...args) => { minted.push(args); return "x"; } } });
    const scoped = await machine.hello(MACHINE);
    const root = await addNotes(machine, scoped);
    const local = await machine.hello();
    const refusals = [[scoped, { error: "Unsupported", why: "machine-root" }], [local, { error: "NotFound" }]];
    for (const [session, body] of refusals) {
      const answer = await machine.answer({ op: "preview", session, root, rel: "a.md" });
      assert.deepEqual(answer, { status: 200, body });
    }
    assert.deepEqual(minted, []);
  });
});
