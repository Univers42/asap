"use strict";
// Every page's native menu (web tab, app view, preview), built by main from the tab's own state.
// What the page put under the pointer is copied, or opened and saved only after main's checks
// (HL11); the file items are a preview's alone (HL12).
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { EventEmitter } = require("node:events");
const { createPreviewRegistry } = require("../desktop-browser-preview.js");
const { createPageMenu } = require("../desktop-page-menu.js");
const { createOneShotGrants } = require("../desktop-one-shot.js");

const isOwnNetwork = (host) => typeof host === "string" && /^(?:192\.168\.|10\.)|\.local$/u.test(host);

function world(name = "page.html", { single = false, isWebLane = () => true } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pv-menu-"));
  fs.writeFileSync(path.join(dir, name), "bytes");
  fs.writeFileSync(path.join(dir, "other.html"), "<p>other</p>");
  const previews = createPreviewRegistry();
  const url = previews.mint(dir, name, { single });
  const tab = { id: "t1" };
  previews.claim(url, tab.id);
  const wc = new EventEmitter();
  const calls = [];
  Object.assign(wc, {
    url, getURL: () => wc.url, getTitle: () => "A page", isDestroyed: () => false, mainFrame: null,
    navigationHistory: { canGoBack: () => true, canGoForward: () => false, goBack: () => calls.push(["back"]) },
    copyImageAt: (x, y) => calls.push(["copyImageAt", x, y]),
    downloadURL: (u) => calls.push(["downloadURL", u]),
    inspectElement: (x, y) => calls.push(["inspect", x, y]),
    savePage: async (p, kind) => calls.push(["savePage", p, kind]),
  });
  for (const edit of ["undo", "redo", "cut", "copy", "paste", "selectAll"]) wc[edit] = () => calls.push([edit]);
  const sent = [];
  const clip = [];
  const reloads = [];
  const shown = [];
  const opened = [];
  const Menu = { buildFromTemplate: (template) => ({ template, once: () => {}, popup: (options) => shown.push({ template, options }) }) };
  let answer = { canceled: false };
  const dialog = { showSaveDialog: async (_w, options) => ({ ...answer, filePath: answer.canceled ? undefined : path.join(dir, `saved-${options.defaultPath}`) }) };
  const saves = createOneShotGrants();
  const links = createOneShotGrants();
  const menu = createPageMenu({
    previews, ui: { Menu, dialog, clipboard: { writeText: (text) => clip.push(text) } },
    toPage: (channel, payload) => sent.push({ channel, payload }), reload: (t) => reloads.push(t.id), win: () => ({ id: 1 }),
    isWebLane, isOwnNetwork, saves, links, shell: { openExternal: (u) => opened.push(u) },
  });
  const cancelNextSave = () => { answer = { canceled: true }; };
  const done = () => { previews.killAll(); fs.rmSync(dir, { recursive: true, force: true }); };
  return { dir, previews, url, tab, wc, calls, sent, clip, reloads, shown, opened, saves, links, menu, cancelNextSave, done };
}
const labels = (template) => template.filter((item) => item.label).map((item) => item.label);
const click = (template, label) => template.find((item) => item.label === label).click();
const settle = () => new Promise((resolve) => setTimeout(resolve, 5));

test("HL11: on a preview, a file:/// link and a token source are copy-only; the file items act on the page's own file", async () => {
  const w = world();
  const evil = { linkURL: "file:///etc/passwd", srcURL: "asap-preview://paaaaaaaaaaaaaaaaaaaaaaaaaa/x", selectionText: "/etc/passwd", mediaType: "none", x: 3, y: 4 };
  const template = await w.menu.open(w.tab, w.wc, evil);
  assert.deepEqual(labels(template), ["Copy Link Address", "Copy", "Search the Web for “/etc/passwd”", "Back", "Forward", "Reload", "Show Source", "Reveal in Explorer", "Inspect"]);
  for (const label of ["Copy Link Address", "Copy", "Show Source", "Reveal in Explorer", "Reload"]) click(template, label);
  assert.deepEqual(w.clip, ["file:///etc/passwd"]);
  assert.deepEqual(w.calls, [["copy"]]);
  assert.deepEqual(w.sent, [
    { channel: "browser:preview-file", payload: { tabId: "t1", rel: "page.html", action: "source" } },
    { channel: "browser:preview-file", payload: { tabId: "t1", rel: "page.html", action: "reveal" } },
  ]);
  assert.deepEqual(w.reloads, ["t1"]);
  w.done();
});

test("HL11: a page that navigated inside its token names the file it now shows", async () => {
  const w = world();
  w.wc.url = w.url.replace(/page\.html$/u, "other.html");
  click(await w.menu.open(w.tab, w.wc, { mediaType: "none" }), "Show Source");
  assert.equal(w.sent[0].payload.rel, "other.html");
  w.done();
});

test("HL12: a tab that does not own the token, or a page on another scheme, gets no file items", async () => {
  const w = world();
  assert.ok(!labels(await w.menu.open({ id: "t2" }, w.wc, { mediaType: "none" })).includes("Show Source"));
  w.wc.url = "https://example.com/";
  assert.deepEqual(labels(await w.menu.open(w.tab, w.wc, { mediaType: "image", x: 1, y: 2 })), ["Copy Image", "Inspect"]);
  w.done();
});

test("a web page's link opens in a new tab through main's grant, and a site menu pops at the window", async () => {
  const w = world();
  w.wc.url = "https://example.com/";
  w.menu.attach(w.tab, w.wc);
  w.wc.emit("context-menu", {}, { linkURL: "https://other.example/", mediaType: "none" });
  for (let i = 0; i < 100 && w.shown.length === 0; i += 1) await settle();
  const template = w.shown[0].template;
  assert.deepEqual(w.shown[0].options, { window: { id: 1 } });
  assert.deepEqual(labels(template), ["Open Link in New Tab", "Open Link in System Browser", "Save Link As…", "Copy Link Address", "Inspect"]);
  click(template, "Open Link in New Tab");
  assert.deepEqual(w.sent, [{ channel: "browser:menu-open", payload: { fromTabId: "t1", url: "https://other.example/" } }]);
  assert.equal(w.links.take("t1", "https://other.example/"), true);
  click(template, "Open Link in System Browser");
  assert.deepEqual(w.opened, ["https://other.example/"]);
  click(template, "Save Link As…");
  assert.deepEqual(w.calls, [["downloadURL", "https://other.example/"]]);
  assert.equal(w.saves.take(w.wc, "https://other.example/"), true);
  w.done();
});

test("an editable field offers the edit items, enabled by what Chromium says it can do", async () => {
  const w = world();
  w.wc.url = "https://example.com/";
  const editFlags = { canUndo: false, canCut: true, canCopy: true, canPaste: true, canSelectAll: true };
  const template = await w.menu.open(w.tab, w.wc, { isEditable: true, editFlags, mediaType: "none" });
  assert.deepEqual(labels(template), ["Undo", "Redo", "Cut", "Copy", "Paste", "Paste as Plain Text", "Delete", "Select All", "Inspect"]);
  assert.equal(template.find((item) => item.label === "Undo").enabled, false);
  for (const label of ["Cut", "Copy", "Paste", "Select All"]) click(template, label);
  assert.deepEqual(w.calls, [["cut"], ["copy"], ["paste"], ["selectAll"]]);
  w.done();
});

test("a bare page offers navigation, Save Page As and Inspect; a cancelled save writes nothing (WM9)", async () => {
  const w = world();
  w.wc.url = "https://example.com/";
  const template = await w.menu.open(w.tab, w.wc, { mediaType: "none", x: 7, y: 8 });
  assert.deepEqual(labels(template), ["Back", "Forward", "Reload", "Save Page As…", "Print…", "Select All", "Inspect"]);
  assert.equal(template.find((item) => item.label === "Forward").enabled, false);
  click(template, "Back");
  click(template, "Inspect");
  click(template, "Save Page As…");
  await settle();
  w.cancelNextSave();
  click(template, "Save Page As…");
  await settle();
  assert.deepEqual(w.calls, [["back"], ["inspect", 7, 8], ["savePage", path.join(w.dir, "saved-A page.html"), "HTMLComplete"]]);
  w.done();
});

test("WM10, WM11: an app's view gets neither Inspect nor any Save item", async () => {
  const w = world("page.html", { isWebLane: () => false });
  w.wc.url = "https://app.example/";
  const template = await w.menu.open(w.tab, w.wc, { linkURL: "https://app.example/x", mediaType: "image", srcURL: "https://app.example/a.png" });
  assert.deepEqual(labels(template), ["Open Link in New Tab", "Open Link in System Browser", "Copy Link Address", "Open Image in New Tab", "Copy Image", "Copy Image Address"]);
  w.done();
});

test("a page that moved while the menu was being built gets no menu", async () => {
  const w = world();
  const pending = w.menu.open(w.tab, w.wc, { mediaType: "none" });
  w.wc.url = "https://example.com/";
  assert.equal(await pending, null);
  w.done();
});

test("an image preview offers Copy Image and Save Image As, saving the token's own file", async () => {
  const w = world("pic.png", { single: true });
  const template = await w.menu.open(w.tab, w.wc, { mediaType: "image", srcURL: "file:///etc/shadow", x: 10, y: 20 });
  assert.deepEqual(labels(template), ["Save Image As…", "Copy Image", "Copy Image Address", "Back", "Forward", "Reload", "Open in Editor", "Reveal in Explorer", "Inspect"]);
  click(template, "Copy Image");
  assert.deepEqual(w.calls, [["copyImageAt", 10, 20]]);
  await click(template, "Save Image As…");
  for (let i = 0; i < 100 && !fs.existsSync(path.join(w.dir, "saved-pic.png")); i += 1) await settle();
  assert.equal(fs.readFileSync(path.join(w.dir, "saved-pic.png"), "utf8"), "bytes");
  w.done();
});

test("a PDF preview offers navigation and its file items", async () => {
  const w = world("doc.pdf", { single: true });
  assert.deepEqual(labels(await w.menu.open(w.tab, w.wc, { mediaType: "plugin" })), ["Back", "Forward", "Reload", "Open in Editor", "Reveal in Explorer", "Inspect"]);
  w.done();
});
