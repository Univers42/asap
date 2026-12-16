// app://files, the files edition's view of this computer's folders (ADR 0098). The host exists only
// when main hands the handler a files API (LF5), its pages carry an enforced CSP with no network
// source (LF6), only its exact index page may be framed, and only by the app (LF2), and main, not
// the page, names the frame behind every api/fs request (LF4, files-origin spike RESULT (a)).
const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const { resolveAppRequest, filesCsp, createAppHandler } = require("../desktop-app-protocol");
const { isAllowedSubframeUrl, rendererCsp, isFilesPage, DROP_PAGE } = require("../desktop-guards");
const { FRAME_HEADER, stampFrame, filesFrameKey, wantsLocalFolders, askOver, editsBox, machineEditsBox, sensitiveBox, workspaceBox, trashFolderBox, showBox, machineDeleteBox, folderPicker } = require("../desktop-files-host");

const rendererDir = "/opt/osionos/renderer";
const present = new Set(["index.html", "editor/index.html", "editor/assets/main.js", "terminal/index.html"].map((f) => path.join(rendererDir, f)));
const isFile = (f) => present.has(f);
const resolve = (url, hasFilesHost) => resolveAppRequest(url, { rendererDir, isFile, hasFilesHost });

describe("resolveAppRequest — app://files (LF5)", () => {
  it("serves renderer/editor and routes api/fs only when the files host is on", () => {
    assert.deepEqual(resolve("app://files/index.html", true), { status: 200, file: path.join(rendererDir, "editor/index.html"), policy: "files" });
    assert.deepEqual(resolve("app://files/assets/main.js", true), { status: 200, file: path.join(rendererDir, "editor/assets/main.js"), policy: "files" });
    assert.deepEqual(resolve("app://files/api/fs", true), { filesApi: true });
  });
  for (const url of ["app://files/index.html", "app://files/api/fs", "app://files/assets/main.js"]) {
    it(`${url} is a 404 outside FILES`, () => assert.equal(resolve(url, false).status, 404));
  }
  for (const url of ["app://files/missing.js", "app://files/..%2findex.html", "app://files/..%2fterminal/index.html", "app://files/api/fs/x", "app://files/api", "app://files/"]) {
    it(`${url} is a 404 with the files policy`, () => assert.deepEqual(resolve(url, true), { status: 404, policy: "files" }));
  }
  it("leaves app://osionos/api/fs to the app's own routes", () => {
    assert.equal(resolve("app://osionos/api/fs", true).filesApi, undefined);
  });
});

describe("filesCsp (LF6)", () => {
  const csp = filesCsp();
  it("has no network source and nothing but the app above it", () => {
    assert.doesNotMatch(csp, /https?:|wss?:|\*/);
    for (const d of ["default-src 'self'", "connect-src 'self'", "frame-src 'none'", "object-src 'none'", "base-uri 'none'", "form-action 'none'", "frame-ancestors app://osionos"]) {
      assert.ok(csp.split("; ").includes(d), d);
    }
  });
  it("is enforced on every files response, the 404 included", async () => {
    const seen = [];
    const filesApi = async (request) => { seen.push(request.method); return new Response("{}"); };
    const handler = createAppHandler({ net: { fetch: async () => new Response("<html>") }, rendererDir, baasTarget: "http://127.0.0.1:1", rendererPolicy: "", rendererCspHeader: "content-security-policy-report-only", filesApi });
    const page = await handler(new Request("app://files/index.html"));
    const missing = await handler(new Request("app://files/nope"));
    for (const res of [page, missing]) {
      assert.equal(res.headers.get("content-security-policy"), csp);
      assert.equal(res.headers.get("content-security-policy-report-only"), null);
    }
    assert.equal(missing.status, 404);
    await handler(new Request("app://files/api/fs", { method: "POST", body: "{}" }));
    assert.deepEqual(seen, ["POST"]);
  });
  it("without a files API the host is a 404 and nothing is called", async () => {
    const handler = createAppHandler({ net: { fetch: async () => assert.fail("no file is read") }, rendererDir, baasTarget: "http://127.0.0.1:1", rendererPolicy: "", rendererCspHeader: "content-security-policy" });
    assert.equal((await handler(new Request("app://files/index.html"))).status, 404);
    assert.equal((await handler(new Request("app://files/api/fs", { method: "POST", body: "{}" }))).status, 404);
  });
});

describe("the app frames app://files only in FILES, only at its exact page (LF2)", () => {
  it("allows the exact index page as a subframe when the files host is on", () => {
    assert.equal(isAllowedSubframeUrl("app://files/index.html", { filesFrame: true }), true);
    assert.equal(isAllowedSubframeUrl("app://files/index.html"), false);
  });
  for (const url of ["app://files/index.html?view=file", "app://files/", "app://files/index.html#x", "app://files/assets/main.js", "app://files/api/fs", "app://files/./index.html", "app://FILES/index.html"]) {
    it(`refuses ${url}`, () => assert.equal(isAllowedSubframeUrl(url, { filesFrame: true }), false));
  }
  it("names app://files in the app's frame-src only when asked", () => {
    assert.match(rendererCsp({ filesFrame: true }), /frame-src [^;]*app:\/\/files\//);
    assert.doesNotMatch(rendererCsp({}), /app:\/\/files/);
  });
});

describe("main names the frame behind an api/fs request (LF4)", () => {
  const frame = (processId, routingId, extra = {}) => ({ processId, routingId, origin: "app://files", url: "app://files/index.html", ...extra });
  it("drops a page-supplied header in any case and stamps the real frame on app://files", () => {
    const headers = stampFrame({ url: "app://files/api/fs", frame: frame(4, 9), requestHeaders: { "X-Asap-Frame": "1:1", Accept: "*/*" } });
    assert.deepEqual(headers, { Accept: "*/*", [FRAME_HEADER]: "4:9" });
  });
  it("stamps nothing elsewhere or without a frame, but still drops the page's copy", () => {
    assert.deepEqual(stampFrame({ url: "app://osionos/api/pages", frame: frame(4, 9), requestHeaders: { [FRAME_HEADER]: "4:9" } }), {});
    assert.deepEqual(stampFrame({ url: "app://files/api/fs", frame: null, requestHeaders: { [FRAME_HEADER]: "4:9" } }), {});
  });
  const mainFrame = { name: "top" };
  const frames = new Map([
    ["4:9", frame(4, 9, { parent: mainFrame })],
    ["4:10", frame(4, 10, { parent: { name: "https iframe" } })],
    ["4:11", frame(4, 11, { parent: mainFrame, origin: "app://osionos" })],
    ["4:12", frame(4, 12, { parent: mainFrame, url: "app://files/index.html?view=file" })],
  ]);
  const fromId = (p, r) => frames.get(`${p}:${r}`) ?? null;
  it("accepts only the files page framed directly by the app's top frame", () => {
    assert.equal(filesFrameKey("4:9", { fromId, mainFrame }), "4:9");
    for (const key of ["4:10", "4:11", "4:12", "4:99", "", null, "4:9:1", "x:9", "4 :9", "04:9"]) {
      assert.equal(filesFrameKey(key, { fromId, mainFrame }), null, String(key));
    }
    assert.equal(filesFrameKey("4:9", { fromId, mainFrame: null }), null);
  });
});

describe("one switch turns the folders off (LF22)", () => {
  const config = path.join(__dirname, "no-such-config.json");
  it("is on by default in FILES and off by ASAP_LOCAL_FOLDERS=0", () => {
    assert.equal(wantsLocalFolders({}, config), true);
    assert.equal(wantsLocalFolders({ ASAP_LOCAL_FOLDERS: "0" }, config), false);
    assert.equal(wantsLocalFolders({ ASAP_LOCAL_FOLDERS: "1" }, config), true);
  });
  it("reads localFolders:false from the edition config", () => {
    const fs = require("node:fs");
    const os = require("node:os");
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lf22-"));
    const file = path.join(dir, "desktop-config.json");
    fs.writeFileSync(file, JSON.stringify({ localStore: "files", localFolders: false }));
    assert.equal(wantsLocalFolders({}, file), false);
    assert.equal(wantsLocalFolders({ ASAP_LOCAL_FOLDERS: "1" }, file), true);
    fs.rmSync(dir, { recursive: true });
  });
});

describe("the boxes that guard a save are main's own (ADR 0099 LF32, LF37)", () => {
  const dialogAnswering = (response, seen) => ({ showMessageBox: async (win, options) => { seen.push({ win, options }); return { response }; } });

  it("names the folder's label and path, and only the second button allows edits", async () => {
    const seen = [];
    const win = {};
    const box = editsBox({ label: "~/notes", path: "/Users/me/notes" });
    assert.equal(await askOver(dialogAnswering(1, seen), win, box), true);
    assert.equal(await askOver(dialogAnswering(0, seen), win, box), false);
    const { options } = seen[0];
    assert.equal(seen[0].win, win);
    assert.deepEqual(options.buttons, ["Keep read-only", "Allow edits"]);
    assert.equal(options.defaultId, 0);
    assert.equal(options.cancelId, 0);
    assert.match(options.message, /~\/notes/);
    assert.match(options.detail, /\/Users\/me\/notes/);
  });

  it("keeps things as they are with no window to draw over", async () => {
    const seen = [];
    assert.equal(await askOver(dialogAnswering(1, seen), null, editsBox({ label: "a", path: "/a" })), false);
    assert.deepEqual(seen, []);
  });

  it("defaults the confirm before a file tools run to Cancel", () => {
    const box = sensitiveBox({ label: "~/site", name: ".github/workflows/ci.yml" });
    assert.deepEqual(box.buttons, ["Cancel", "Save"]);
    assert.match(box.message, /\.github\/workflows\/ci\.yml/);
  });

  it("LF55 names a move into a folder tools run by both ends, Cancel first", () => {
    const box = sensitiveBox({ label: "~/site", name: "hooks/pre-commit", into: ".husky" });
    assert.deepEqual(box.buttons, ["Cancel", "Move"]);
    assert.match(box.message, /Move “hooks\/pre-commit” into “\.husky” in “~\/site”\?/);
    assert.match(sensitiveBox({ label: "~/site", name: ".husky", folder: true, into: "" }).message, /Move “\.husky” to the top of “~\/site”\?/);
  });

  it("LF55 names a rename tools run by its old and new name, never as a move, Cancel first", () => {
    const box = sensitiveBox({ label: "~/site", name: "hooks", folder: true, newName: ".husky" });
    assert.deepEqual(box.buttons, ["Cancel", "Rename"]);
    assert.match(box.message, /Rename “hooks” to “\.husky” in “~\/site”\?/);
    assert.match(sensitiveBox({ label: "~/site", name: ".github/workflows/ci.yml", newName: "ci2.yml" }).message, /Rename “\.github\/workflows\/ci\.yml” to “ci2\.yml”/);
  });

  it("LF52 names a new folder tools run as a folder to create, Cancel first", () => {
    const box = sensitiveBox({ label: "~/site", name: ".husky", folder: true });
    assert.deepEqual(box.buttons, ["Cancel", "Create folder"]);
    assert.match(box.message, /folder “\.husky” in “~\/site”/);
  });
});

describe("the boxes of a machine folder name it as the page shows it, never by a remote path (MW18, MW17, MS22)", () => {
  const dialogAnswering = (response, seen) => ({ showMessageBox: async (win, options) => { seen.push({ win, options }); return { response }; } });

  it("MW18 asks to allow edits in the folder on the machine, Cancel first and the default", async () => {
    const seen = [];
    const box = machineEditsBox({ label: "~/notes", machine: "build box" });
    assert.equal(await askOver(dialogAnswering(1, seen), {}, box), true);
    assert.equal(await askOver(dialogAnswering(0, seen), {}, box), false);
    const { options } = seen[0];
    assert.deepEqual(options.buttons, ["Cancel", "Allow edits"]);
    assert.equal(options.defaultId, 0);
    assert.equal(options.cancelId, 0);
    assert.equal(options.message, "Allow edits in “~/notes” on “build box”?");
    assert.doesNotMatch(JSON.stringify(box), /\/home|\/Users/);
  });

  it("MW17 names the machine in a sensitive save or new folder, and says its tools run it", () => {
    const save = sensitiveBox({ label: "~/notes", machine: "build box", name: ".envrc" });
    assert.deepEqual(save.buttons, ["Cancel", "Save"]);
    assert.equal(save.message, "Save “.envrc” in “~/notes” on “build box”?");
    assert.match(save.detail, /Tools on that machine/);
    const folder = sensitiveBox({ label: "~/notes", machine: "build box", name: ".vscode", folder: true });
    assert.deepEqual(folder.buttons, ["Cancel", "Create folder"]);
    assert.equal(folder.message, "Create the folder “.vscode” in “~/notes” on “build box”?");
    assert.match(folder.detail, /Tools on that machine/);
    assert.doesNotMatch(sensitiveBox({ label: "~/site", name: ".envrc" }).message, /on “/);
  });

  it("MW17 names both ends and the machine in a sensitive rename or move", () => {
    const rename = sensitiveBox({ label: "~/notes", machine: "build box", name: "notes.md", newName: ".envrc" });
    assert.deepEqual(rename.buttons, ["Cancel", "Rename"]);
    assert.equal(rename.message, "Rename “notes.md” to “.envrc” in “~/notes” on “build box”?");
    assert.match(rename.detail, /Tools on that machine/);
    const move = sensitiveBox({ label: "~/notes", machine: "build box", name: "notes.md", into: "bin" });
    assert.equal(move.message, "Move “notes.md” into “bin” in “~/notes” on “build box”?");
    assert.match(move.detail, /Tools on that machine/);
    assert.equal(sensitiveBox({ label: "~/site", name: "a", into: "" }).message, "Move “a” to the top of “~/site”?");
    assert.equal(sensitiveBox({ label: "~/site", name: "a", newName: ".envrc" }).message, "Rename “a” to “.envrc” in “~/site”?");
    assert.match(sensitiveBox({ label: "~/site", name: "a", newName: ".envrc" }).detail, /Tools on this computer/);
  });

  it("MW15 a delete names the entry, the folder, the machine and the exact counts; Cancel first and the default", async () => {
    const seen = [];
    const box = machineDeleteBox({ label: "~/notes", machine: "build box", name: "box", folder: true, files: 3, folders: 1, skipped: 0 });
    assert.equal(await askOver(dialogAnswering(0, seen), {}, box), false);
    assert.equal(await askOver(dialogAnswering(1, seen), {}, box), true);
    const { options } = seen[0];
    assert.deepEqual(options.buttons, ["Cancel", "Delete"]);
    assert.equal(options.defaultId, 0);
    assert.equal(options.cancelId, 0);
    assert.equal(options.message, "Delete “box” from “~/notes” on “build box”?");
    assert.equal(options.detail, "It holds 3 files and 1 folder.\n\nThis cannot be undone.");
    const odd = machineDeleteBox({ label: "~/notes", machine: "build box", name: "box", folder: true, files: 1, folders: 2, skipped: 1 });
    assert.equal(odd.detail, "It holds 1 file and 2 folders.\n1 entry cannot be shown; it stays, with the folders that hold it.\n\nThis cannot be undone.");
    assert.match(machineDeleteBox({ label: "l", machine: "m", name: "x", folder: true, files: 0, folders: 0, skipped: 2 }).detail, /^It holds 0 files and 0 folders\.\n2 entries cannot be shown;/);
    const file = machineDeleteBox({ label: "~/notes", machine: "build box", name: "a.md", folder: false, files: 0, folders: 0, skipped: 0 });
    assert.equal(file.message, "Delete “a.md” from “~/notes” on “build box”?");
    assert.equal(file.detail, "This cannot be undone.");
  });

  it("MS22 no longer promises a shown folder can never change", () => {
    assert.doesNotMatch(showBox({ label: "~/notes", machine: "build box" }).detail, /Nothing there can be changed/);
  });

  it("MW36 says a shown folder can be read and changed, and how to make it read-only", () => {
    assert.equal(showBox({ label: "~/notes", machine: "build box" }).detail, "ASAP will be able to read and change files in that folder on that machine. Make read-only from its menu.");
    assert.doesNotMatch(JSON.stringify(showBox({ label: "~/notes", machine: "build box" })), /Nothing there changes until you allow edits/);
  });

  it("MW36 the folder picker says the chosen folder will be readable and editable", () => {
    assert.deepEqual(folderPicker, { title: "Show a folder in the Explorer", message: "ASAP will be able to read and change files in the folder you choose. Make read-only from its menu.", properties: ["openDirectory"] });
  });

  it("MW37 says a folder its server cannot write safely is shown read-only", () => {
    assert.equal(showBox({ label: "~/notes", machine: "build box", readOnly: true }).detail, "ASAP will be able to read files in that folder on that machine. That machine cannot change them safely, so it is shown read-only.");
  });
});

describe("the boxes of a folder opened as a workspace are main's own (ADR 0100 LF40, LF44)", () => {
  const dialogAnswering = (response, seen) => ({ showMessageBox: async (win, options) => { seen.push({ win, options }); return { response }; } });

  it("LF40 names the folder, states the four effects, and only the second button opens it", async () => {
    const seen = [];
    const win = {};
    const box = workspaceBox({ label: "~/notes", path: "/Users/me/notes" });
    assert.deepEqual(box.buttons, ["Cancel", "Open as workspace"]);
    assert.equal(await askOver(dialogAnswering(1, seen), win, box), true);
    for (const response of [0, 2, -1]) assert.equal(await askOver(dialogAnswering(response, seen), win, box), false);
    const { options } = seen[0];
    assert.equal(options.defaultId, 0);
    assert.equal(options.cancelId, 0);
    assert.match(options.message, /~\/notes/);
    assert.match(options.detail, /\/Users\/me\/notes/);
    for (const effect of [/\.omd files become pages/, /saved into those files/, /first edit adds an id and ASAP fields to the front matter/, /moves its file to the Trash/]) assert.match(options.detail, effect);
  });

  it("LF44 names the folder and its page count, and only the second button trashes it", async () => {
    const seen = [];
    const box = trashFolderBox({ name: "Recipes", count: 12 });
    assert.deepEqual(box.buttons, ["Cancel", "Move to Trash"]);
    assert.match(box.message, /Recipes/);
    assert.match(`${box.message} ${box.detail}`, /12 pages/);
    assert.equal(await askOver(dialogAnswering(0, seen), {}, box), false);
    assert.equal(await askOver(dialogAnswering(1, seen), {}, box), true);
    assert.equal(seen[0].options.defaultId, 0);
  });

  it("LF40 LF44 keep everything as it is with no window to draw over", async () => {
    const seen = [];
    assert.equal(await askOver(dialogAnswering(1, seen), null, workspaceBox({ label: "a", path: "/a" })), false);
    assert.equal(await askOver(dialogAnswering(1, seen), null, trashFolderBox({ name: "a", count: 1 })), false);
    assert.deepEqual(seen, []);
  });
});

// The drop overlay (tree-row-to-page-body ruling, TD-13): the app lays this static files-origin page
// over a page body while a tree row is dragged, so the browser has a drop target in the tree's own
// process. It may be framed; it is not a files page, so main never names a frame key for it.
describe("the drop overlay page is framed and holds no fs key (TD-13)", () => {
  it("is exactly app://files/drop.html, allowed as a subframe only when the files host is on", () => {
    assert.equal(DROP_PAGE, "app://files/drop.html");
    assert.equal(isAllowedSubframeUrl(DROP_PAGE, { filesFrame: true }), true);
    assert.equal(isAllowedSubframeUrl(DROP_PAGE), false);
  });
  for (const url of ["app://files/drop.html?machine=11111111-1111-4111-8111-111111111111", "app://files/drop.html?x=1", "app://files/drop.html#x", "app://files/Drop.html", "app://files/drop.js", "app://files/./drop.html", "app://files/drop.html/", "app://osionos/drop.html", "app://terminal/drop.html"]) {
    it(`refuses ${url}`, () => assert.equal(isAllowedSubframeUrl(url, { filesFrame: true }), false));
  }
  it("is not a files page, so a frame showing it gets no key and can run no api/fs op", () => {
    assert.equal(isFilesPage(DROP_PAGE), false);
    const mainFrame = { name: "top" };
    const overlay = { processId: 4, routingId: 20, origin: "app://files", url: DROP_PAGE, parent: mainFrame };
    const tree = { ...overlay, routingId: 9, url: "app://files/index.html" };
    const fromId = (p, r) => (r === 20 ? overlay : r === 9 ? tree : null);
    assert.equal(filesFrameKey("4:9", { fromId, mainFrame }), "4:9");
    assert.equal(filesFrameKey("4:20", { fromId, mainFrame }), null);
  });
  it("is served as a plain file of the files root, under the files CSP with no inline script (TD-14)", async () => {
    const dropFile = path.join(rendererDir, "editor/drop.html");
    const exists = (f) => f === dropFile;
    assert.deepEqual(resolveAppRequest(DROP_PAGE, { rendererDir, isFile: exists, hasFilesHost: true }), { status: 200, file: dropFile, policy: "files" });
    assert.equal(resolveAppRequest(DROP_PAGE, { rendererDir, isFile: exists, hasFilesHost: false }).status, 404);
    const handler = createAppHandler({ net: { fetch: async () => new Response("<html>") }, rendererDir, baasTarget: "http://127.0.0.1:1", rendererPolicy: "", rendererCspHeader: "content-security-policy-report-only", filesApi: async () => assert.fail("the overlay page is not an api call") });
    const res = await handler(new Request(DROP_PAGE));
    assert.equal(res.headers.get("content-security-policy"), filesCsp());
    const scriptSrc = filesCsp().split("; ").find((directive) => directive.startsWith("script-src "));
    assert.equal(scriptSrc.includes("'unsafe-inline'"), false, scriptSrc);
  });
});
