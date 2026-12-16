// Open in Browser (ADR 0117 HL14 HL15, asap #243): a local HTML page goes to the default browser only
// as its checked realpath's file URL, after the owner's yes in a box asked on every open, Cancel first.
const { describe, it, beforeEach, afterEach } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const { askOver, browserBox } = require("../desktop-files-host");
const { hostActionsFor } = require("../desktop-host-actions");

const native = path.join(__dirname, "..", "native");
const ROOT = "a".repeat(16);

function post(body) {
  const request = new Request("app://files/api/fs", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  Object.defineProperty(request, "initiatorOrigin", { value: "app://files" });
  return request;
}

describe("Open in Browser (ADR 0117 HL14 HL15)", { skip: process.platform === "win32" && "Windows is off this round (LF23)" }, () => {
  let dir, opened, asked, confirm, focused, api, session;
  const open = async (rel) => (await api.handle(post({ op: "openInBrowser", session, root: ROOT, rel }))).json();

  // A fresh session whose ops answer Interrupted past `deadline` ms (the default deadline unless a test asks).
  async function reopen(deadline = 10_000) {
    const { createFsApi } = await import(pathToFileURL(path.join(native, "hostFsApi.mjs")).href);
    const { createFsSessions } = await import(pathToFileURL(path.join(native, "hostFsSessions.mjs")).href);
    const roots = { list: async () => [], resolve: async (id) => (id === ROOT ? dir : null), remove: async () => true };
    const host = { openInBrowser: async (real) => { opened.push(real); } };
    const sessions = createFsSessions({
      roots, chooseFolder: async () => null, isFocused: () => focused, isLive: () => true, host, opTimeoutMs: deadline,
      confirmBrowser: async (page) => { asked.push(page); return confirm(page); },
    });
    api = createFsApi({ sessions, frameOf: () => "7:3", log: () => {} });
    session = (await (await api.handle(post({ op: "hello" }))).json()).session;
  }

  beforeEach(async () => {
    dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "open-in-browser-")));
    for (const rel of ["site/index.html", "site/b.HTM", "site/c.xhtml", "site/notes.md", "site/evil.desktop", ".config/p.html", "site/.drafts/p.html", ".asap/p.html"]) {
      fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
      fs.writeFileSync(path.join(dir, rel), "<p>x</p>");
    }
    fs.mkdirSync(path.join(dir, "site", "folder.html"));
    fs.symlinkSync("evil.desktop", path.join(dir, "site", "a.html"));
    fs.symlinkSync(".drafts/p.html", path.join(dir, "site", "draft.html"));
    opened = [];
    asked = [];
    focused = true;
    confirm = async () => true;
    await reopen();
  });

  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

  it("opens a page's realpath after the owner's yes, answering no path, for .html, .htm and .xhtml", async () => {
    for (const rel of ["site/index.html", "site/b.HTM", "site/c.xhtml"]) assert.deepEqual(await open(rel), { ok: true }, rel);
    assert.deepEqual(opened, ["site/index.html", "site/b.HTM", "site/c.xhtml"].map((rel) => path.join(dir, rel)));
    assert.deepEqual(asked, [{ name: "index.html" }, { name: "b.HTM" }, { name: "c.xhtml" }]);
  });

  it("asks on every open: a second open of the same page asks again (HL15)", async () => {
    await open("site/index.html");
    await open("site/index.html");
    assert.equal(asked.length, 2);
  });

  it("refuses a file that is not an HTML page by its realpath, a folder, and a.html linking to a .desktop launcher, asking nothing", async () => {
    for (const rel of ["site/notes.md", "site/folder.html", "site/a.html"]) {
      assert.deepEqual(await open(rel), { error: "Unsupported", why: "not-html" }, rel);
    }
    assert.deepEqual([asked, opened], [[], []]);
  });

  it("refuses a hidden or private segment, by the name asked or the name a link resolves to", async () => {
    for (const rel of [".config/p.html", "site/.drafts/p.html", ".asap/p.html", "site/draft.html"]) {
      assert.deepEqual(await open(rel), { error: "PermissionDenied", why: "private" }, rel);
    }
    assert.deepEqual([asked, opened], [[], []]);
  });

  it("answers declined on the owner's no, and Escape in the real box is a no: openExternal is never called", async () => {
    confirm = async () => false;
    assert.deepEqual(await open("site/index.html"), { error: "PermissionDenied", why: "declined" });
    const escape = { showMessageBox: async (_win, box) => ({ response: box.cancelId }) };
    confirm = (page) => askOver(escape, {}, browserBox(page));
    assert.deepEqual(await open("site/index.html"), { error: "PermissionDenied", why: "declined" });
    assert.deepEqual(opened, []);
  });

  it("asks nothing and opens nothing while main may not show a box (window not focused)", async () => {
    focused = false;
    assert.deepEqual(await open("site/index.html"), { error: "Interrupted" });
    assert.deepEqual([asked, opened], [[], []]);
  });

  // The checks around the box run under a 400 ms deadline here (a few lstats, even at load average 43 they
  // finish well inside it); the box answers after 1 s, past it.
  it("waits for the owner past the op deadline, since the box is asked outside the queue", async () => {
    await reopen(400);
    confirm = () => new Promise((resolve) => { setTimeout(() => resolve(true), 1000); });
    assert.deepEqual(await open("site/index.html"), { ok: true });
    assert.equal(opened.length, 1);
  });

  it("does not open a page swapped while the box was open: a launcher link is not-html, another page is Conflict", async () => {
    const page = path.join(dir, "site", "index.html");
    confirm = async () => { fs.rmSync(page); fs.symlinkSync("evil.desktop", page); return true; };
    assert.deepEqual(await open("site/index.html"), { error: "Unsupported", why: "not-html" });
    fs.rmSync(page);
    fs.writeFileSync(page, "<p>x</p>");
    confirm = async () => { fs.rmSync(page); fs.symlinkSync("c.xhtml", page); return true; };
    assert.deepEqual(await open("site/index.html"), { error: "Conflict" });
    assert.deepEqual(opened, []);
  });
});

describe("Open in Browser's box and main's dep", () => {
  it("puts Cancel first, so it is the default and the Escape answer, and says what the page can do (HL15)", () => {
    const box = browserBox({ name: "a\u202eb.html" });
    assert.deepEqual(box.buttons, ["Cancel", "Open in Browser"]);
    assert.match(box.message, /a\\u\{202e\}b\.html/u);
    assert.match(box.detail, /outside ASAP's protection, with internet access/u);
    assert.match(box.detail, /loading other files with fetch or modules/u);
    assert.match(box.detail, /read the other files in its folder/u);
  });

  it("hands shell.openExternal the realpath's file URL and nothing else (HL14)", async () => {
    const calls = [];
    const shell = { openExternal: async (url) => { calls.push(url); } };
    await hostActionsFor({ clipboard: {}, shell }).openInBrowser("/tmp/a b/#x.html");
    // Windows resolves a rootless-drive path against the current drive: file:///D:/tmp/...
    assert.equal(calls.length, 1);
    assert.match(calls[0], /^file:\/\/\/(?:[A-Za-z]:\/)?tmp\/a%20b\/%23x\.html$/u);
  });
});
