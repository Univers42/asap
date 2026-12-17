// The host actions behind the files frame's menus (ADR 0109, ruling WB4 WB5 WB6 WB8): reveal, copy a
// path and open a terminal in a folder. Each is an explicit row of the API's gate, resolves its path in
// main inside the granted root, and answers the frame `{ok}` or a refusal, never the path itself.
const { describe, it, beforeEach } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { pathToFileURL } = require("node:url");

const native = path.join(__dirname, "..", "native");

function post(body, { headers = {}, initiator = "app://files", method = "POST" } = {}) {
  const init = { method, headers: { "content-type": "application/json", ...headers } };
  if (body !== undefined && method !== "GET") init.body = typeof body === "string" ? body : JSON.stringify(body);
  const request = new Request("app://files/api/fs", init);
  Object.defineProperty(request, "initiatorOrigin", { value: initiator });
  return request;
}
const ID_A = "a".repeat(16);
const ID_GONE = "b".repeat(16);
const OPS = [
  { op: "reveal", rel: "notes/a.md" },
  { op: "openTerminal", rel: "notes" },
  { op: "copyPath", rel: "notes/a.md", relative: false },
];

describe("host actions (ADR 0109 WB4 WB5 WB6)", { skip: process.platform === "win32" && "Windows is off this round (LF23)" }, () => {
  let api, dir, clip, revealed, opened, performed, terminalAnswer;
  const ask = async (body, options) => {
    const response = await api.handle(post(body, options));
    return { status: response.status, body: await response.json() };
  };
  const hello = async () => (await ask({ op: "hello" })).body.session;

  beforeEach(async () => {
    const { createFsApi } = await import(pathToFileURL(path.join(native, "hostFsApi.mjs")).href);
    const { createFsSessions } = await import(pathToFileURL(path.join(native, "hostFsSessions.mjs")).href);
    dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "host-fs-actions-")));
    fs.mkdirSync(path.join(dir, "notes"));
    fs.writeFileSync(path.join(dir, "notes", "a.md"), "# a");
    fs.mkdirSync(path.join(dir, ".git"));
    clip = "before";
    revealed = [];
    opened = [];
    performed = [];
    terminalAnswer = true;
    const roots = { list: async () => [], resolve: async (id) => (id === ID_A ? dir : null), remove: async () => true };
    const host = {
      copyText: (text) => { clip = text; },
      reveal: (real) => { revealed.push(real); },
      openTerminal: async (real) => { opened.push(real); return terminalAnswer; },
    };
    const sessions = createFsSessions({ roots, chooseFolder: async () => null, isFocused: () => true, isLive: () => true, host });
    const call = sessions.call;
    sessions.call = (...args) => call(...args).then((answer) => { performed.push(args[2].op); return answer; });
    api = createFsApi({ sessions, frameOf: () => "7:3", log: () => {} });
  });

  it("refuses every action for GET, a wrong Origin, a non-JSON body and a bad shape, serving none (WB4)", async () => {
    const session = await hello();
    for (const body of OPS.map((one) => ({ ...one, session, root: ID_A }))) {
      assert.equal((await api.handle(post(body, { method: "GET" }))).status, 405);
      assert.equal((await api.handle(post(body, { headers: { origin: "app://osionos" } }))).status, 403);
      assert.equal((await api.handle(post(body, { initiator: "app://osionos" }))).status, 403);
      assert.equal((await api.handle(post(JSON.stringify(body), { headers: { "content-type": "text/plain" } }))).status, 415);
      assert.equal((await ask({ ...body, rel: "../x" })).status, 400);
      assert.equal((await ask({ ...body, path: "/etc" })).status, 400);
    }
    assert.equal((await ask({ op: "copyPath", session, root: ID_A, rel: "notes" })).status, 400);
    assert.equal((await ask({ op: "copyPath", session, root: ID_A, rel: "notes", relative: "yes" })).status, 400);
    assert.deepEqual(performed, []);
    assert.deepEqual([clip, revealed, opened], ["before", [], []]);
  });

  it("refuses every action on an unknown root (WB4)", async () => {
    const session = await hello();
    for (const body of OPS) assert.deepEqual((await ask({ ...body, session, root: ID_GONE })).body, { error: "PermissionDenied" });
    assert.deepEqual([clip, revealed, opened], ["before", [], []]);
  });

  it("copies the absolute and the relative path through main's clipboard, answering no path (WB5)", async () => {
    const session = await hello();
    const absolute = await ask({ op: "copyPath", session, root: ID_A, rel: "notes/a.md", relative: false });
    assert.deepEqual(absolute.body, { ok: true });
    assert.equal(clip, path.join(dir, "notes", "a.md"));
    assert.ok(!JSON.stringify(absolute.body).includes(dir));
    assert.deepEqual((await ask({ op: "copyPath", session, root: ID_A, rel: "notes/a.md", relative: true })).body, { ok: true });
    assert.equal(clip, "notes/a.md");
    await ask({ op: "copyPath", session, root: ID_A, rel: "", relative: true });
    assert.equal(clip, ".");
  });

  it("refuses a name with LF or DEL and leaves the clipboard unchanged (WB5)", async () => {
    fs.writeFileSync(path.join(dir, "notes", "a\nrm -rf ~.md"), "x");
    fs.writeFileSync(path.join(dir, "notes", "b\u007f.md"), "x");
    const session = await hello();
    for (const rel of ["notes/a\nrm -rf ~.md", "notes/b\u007f.md"]) {
      for (const relative of [false, true]) {
        const answer = await ask({ op: "copyPath", session, root: ID_A, rel, relative });
        assert.deepEqual(answer.body, { error: "PermissionDenied", why: "unsafe-name" });
      }
    }
    assert.equal(clip, "before");
  });

  it("refuses .git, by its name and through a link, and a link out of the root (WB5 LF37)", async () => {
    fs.symlinkSync(path.join(dir, ".git"), path.join(dir, "g"));
    fs.symlinkSync(os.tmpdir(), path.join(dir, "out"));
    const session = await hello();
    for (const op of OPS) {
      assert.deepEqual((await ask({ ...op, session, root: ID_A, rel: ".GIT" })).body, { error: "PermissionDenied", why: "git" });
      assert.deepEqual((await ask({ ...op, session, root: ID_A, rel: "g" })).body, { error: "PermissionDenied", why: "git" });
      assert.deepEqual((await ask({ ...op, session, root: ID_A, rel: "out" })).body, { error: "PermissionDenied", why: "link-outside" });
    }
    assert.deepEqual([clip, revealed, opened], ["before", [], []]);
  });

  it("reveals the realpath main resolved (WB6)", async () => {
    fs.symlinkSync(path.join(dir, "notes", "a.md"), path.join(dir, "link.md"));
    const session = await hello();
    assert.deepEqual((await ask({ op: "reveal", session, root: ID_A, rel: "link.md" })).body, { ok: true });
    assert.deepEqual(revealed, [path.join(dir, "notes", "a.md")]);
  });

  it("opens a terminal in a folder, or in a file's folder, and passes main's refusal on (WB10 WB13)", async () => {
    const session = await hello();
    assert.deepEqual((await ask({ op: "openTerminal", session, root: ID_A, rel: "notes" })).body, { ok: true });
    assert.deepEqual((await ask({ op: "openTerminal", session, root: ID_A, rel: "notes/a.md" })).body, { ok: true });
    assert.deepEqual((await ask({ op: "openTerminal", session, root: ID_A, rel: "" })).body, { ok: true });
    assert.deepEqual(opened, [path.join(dir, "notes"), path.join(dir, "notes"), dir]);
    terminalAnswer = false;
    assert.deepEqual((await ask({ op: "openTerminal", session, root: ID_A, rel: "notes" })).body, { error: "PermissionDenied" });
  });
});

describe("host actions with no host (a build without them)", () => {
  it("answers Unsupported", async () => {
    const { createFsApi } = await import(pathToFileURL(path.join(native, "hostFsApi.mjs")).href);
    const { createFsSessions } = await import(pathToFileURL(path.join(native, "hostFsSessions.mjs")).href);
    const roots = { list: async () => [], resolve: async () => os.tmpdir(), remove: async () => true };
    const sessions = createFsSessions({ roots, chooseFolder: async () => null, isFocused: () => true, isLive: () => true });
    const api = createFsApi({ sessions, frameOf: () => "7:3", log: () => {} });
    const session = (await (await api.handle(post({ op: "hello" }))).json()).session;
    const answer = await (await api.handle(post({ op: "reveal", session, root: ID_A, rel: "" }))).json();
    assert.deepEqual(answer, { error: "Unsupported" });
  });
});

// WB6: the desktop opens nothing by path. Walks the shipped sources, not node_modules or the tests.
describe("the desktop tree opens no path (WB6)", () => {
  const root = path.join(__dirname, "..");
  // renderer/ is the web app's build copied in by build.sh (gitignored). A page has no `shell`
  // (main.js gives it no Node), and its bundles carry both words for other things: the board
  // palette's `openPath:` key and Monaco's own `openExternal` opener.
  const SKIP = new Set(["node_modules", "test", "dist", "out", ".generated", "renderer"]);
  function sources(dir) {
    return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
      if (SKIP.has(entry.name) || entry.name.startsWith(".")) return [];
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) return sources(full);
      return /\.(?:c?js|mjs|ts)$/.test(entry.name) ? [full] : [];
    });
  }

  // ADR 0111: the web tab's "open in system browser" is the third, and opens only the tab's own
  // http(s) URL after isBrowsableUrl, the same kind of target as main.js's link handlers. The fourth
  // is Composio's sign-in page for an app (ruling integrations IN29), handed to native/composio.mjs,
  // which opens only https *.composio.dev links (isComposioLink). The fifth is Open in Browser (ADR 0117
  // HL14): the file URL of a realpath hostFsActions checked as an HTML page in a local root. The sixth is a
  // live server's own http://127.0.0.1 address (ADR 0122), refused unless it has that exact shape.
  it("has no shell.openPath, and openExternal only at the two link handlers every contents shares, Composio's sign-in, the web tab's one, the page menu's one and Open in Browser", () => {
    const hits = [];
    for (const file of sources(root)) {
      fs.readFileSync(file, "utf8").split("\n").forEach((line, index) => {
        if (/\bopenPath\b/.test(line)) hits.push(`openPath ${path.relative(root, file)}:${index + 1}`);
        if (/\.openExternal\s*\(/.test(line)) hits.push(`openExternal ${path.relative(root, file)}:${index + 1}`);
      });
    }
    const external = hits.filter((hit) => hit.startsWith("openExternal main.js:"));
    assert.equal(external.length, 1, hits.join("\n"));
    // The two link handlers (a window-open request, a main frame leaving the app) moved out of
    // main.js with their guards; each lets a URL out only through mayLeave (ruling apps-os AO72).
    const links = hits.filter((hit) => hit.startsWith("openExternal desktop-navigation-guards.js:"));
    const guardLines = fs.readFileSync(path.join(root, "desktop-navigation-guards.js"), "utf8").split("\n");
    assert.deepEqual(links.map((hit) => guardLines[Number(hit.split(":").at(-1)) - 1].trim()), [
      "if (throttle.allow()) shell.openExternal(url);",
      "if (mayLeave(url, isOwnersWindow() && startedByOwnTop(event, contents))) shell.openExternal(url);",
    ]);
    const mainLines = fs.readFileSync(path.join(root, "main.js"), "utf8").split("\n");
    assert.equal(external.filter((hit) => /composio: \{ confirm: confirmComposio, confirmRun: confirmComposioRun, openExternal: \(u\) => shell\.openExternal\(u\) \}/.test(mainLines[Number(hit.split(":").at(-1)) - 1])).length, 1, hits.join("\n"));
    const webTab = hits.filter((hit) => hit.startsWith("openExternal desktop-browser.js:"));
    assert.equal(webTab.length, 1, hits.join("\n"));
    const page = hits.filter((hit) => hit.startsWith("openExternal desktop-host-actions.js:"));
    const hostLines = fs.readFileSync(path.join(root, "desktop-host-actions.js"), "utf8").split("\n");
    assert.deepEqual(page.map((hit) => hostLines[Number(hit.split(":").at(-1)) - 1].trim()), [
      "openInBrowser: (real) => shell.openExternal(pathToFileURL(real).href),",
      "openServed: (url) => (SERVED_URL.test(url) ? shell.openExternal(url) : Promise.reject(new Error(\"not a live server address\"))),",
    ]);
    // The page menu's "Open Link in System Browser": public http(s) only, throttled (devil WM5).
    const menu = hits.filter((hit) => hit.startsWith("openExternal desktop-page-actions.js:"));
    const menuLines = fs.readFileSync(path.join(root, "desktop-page-actions.js"), "utf8").split("\n");
    assert.deepEqual(menu.map((hit) => menuLines[Number(hit.split(":").at(-1)) - 1].trim()), [
      "\"open-external\": (url) => { if (can().external(url) && throttle.allow()) shell.openExternal(url); },",
    ]);
    assert.deepEqual(hits.filter((hit) => !external.includes(hit) && !links.includes(hit) && !webTab.includes(hit) && !page.includes(hit) && !menu.includes(hit)), []);
  });
});
