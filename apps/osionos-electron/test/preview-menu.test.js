"use strict";
// ADR 0112 HL11-HL13 and the 2026-12-15 menu audit item 4: a preview page's native menu is built by
// main from the tab's own state; what the page put under the pointer may only be copied.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { EventEmitter } = require("node:events");
const { createPreviewRegistry } = require("../desktop-browser-preview.js");
const { createPreviewMenu } = require("../desktop-preview-menu.js");

function world(name = "page.html", { single = false } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pv-menu-"));
  fs.writeFileSync(path.join(dir, name), "bytes");
  fs.writeFileSync(path.join(dir, "other.html"), "<p>other</p>");
  const previews = createPreviewRegistry();
  const url = previews.mint(dir, name, { single });
  const tab = { id: "t1" };
  previews.claim(url, tab.id);
  const wc = new EventEmitter();
  Object.assign(wc, { url, copied: 0, imageAt: null, getURL: () => wc.url, copy: () => { wc.copied += 1; }, copyImageAt: (x, y) => { wc.imageAt = [x, y]; } });
  const sent = [];
  const clip = [];
  const reloads = [];
  const shown = [];
  const Menu = { buildFromTemplate: (template) => ({ template, once: () => {}, popup: (options) => shown.push({ template, options }) }) };
  const dialog = { showSaveDialog: async (_w, options) => ({ canceled: false, filePath: path.join(dir, `saved-${options.defaultPath}`) }) };
  const menu = createPreviewMenu({
    previews, ui: { Menu, dialog, clipboard: { writeText: (text) => clip.push(text) } },
    toPage: (channel, payload) => sent.push({ channel, payload }), reload: (t) => reloads.push(t.id), win: () => ({ id: 1 }),
  });
  const done = () => { previews.killAll(); fs.rmSync(dir, { recursive: true, force: true }); };
  return { dir, previews, url, tab, wc, sent, clip, reloads, shown, menu, done };
}
const labels = (template) => template.filter((item) => item.label).map((item) => item.label);
const click = (template, label) => template.find((item) => item.label === label).click();

test("HL11: links to another token or file:/// are copy-only; Show Source and Reveal act on the page's own file", async () => {
  const w = world();
  const evil = { linkURL: "file:///etc/passwd", srcURL: "asap-preview://paaaaaaaaaaaaaaaaaaaaaaaaaa/x", selectionText: "/etc/passwd", mediaType: "none", x: 3, y: 4 };
  const template = await w.menu.open(w.tab, w.wc, evil);
  assert.deepEqual(labels(template), ["Copy", "Copy Link Address", "Reload", "Show Source", "Reveal in Explorer"]);
  click(template, "Copy Link Address");
  click(template, "Copy");
  assert.deepEqual(w.clip, ["file:///etc/passwd"]);
  assert.equal(w.wc.copied, 1);
  click(template, "Show Source");
  click(template, "Reveal in Explorer");
  click(template, "Reload");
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

test("HL12: no menu for a tab that does not own the token, nor for a top frame on another scheme", async () => {
  const w = world();
  assert.equal(await w.menu.open({ id: "t2" }, w.wc, { mediaType: "none" }), null);
  w.wc.url = "https://example.com/";
  assert.equal(await w.menu.open(w.tab, w.wc, { mediaType: "none" }), null);
  w.wc.emit("context-menu", {}, { mediaType: "none" });
  assert.equal(w.shown.length, 0);
  w.done();
});

test("an image preview offers Copy Image and Save Image As, saving the token's own file", async () => {
  const w = world("pic.png", { single: true });
  const template = await w.menu.open(w.tab, w.wc, { mediaType: "image", srcURL: "file:///etc/shadow", x: 10, y: 20 });
  assert.deepEqual(labels(template), ["Copy Image", "Save Image As…", "Reload", "Open in Editor", "Reveal in Explorer"]);
  click(template, "Copy Image");
  assert.deepEqual(w.wc.imageAt, [10, 20]);
  await click(template, "Save Image As…");
  assert.equal(fs.readFileSync(path.join(w.dir, "saved-pic.png"), "utf8"), "bytes");
  w.done();
});

test("a PDF preview offers Reload, Open in Editor and Reveal; attach pops the menu at the window", async () => {
  const w = world("doc.pdf", { single: true });
  w.menu.attach(w.tab, w.wc);
  w.wc.emit("context-menu", {}, { mediaType: "plugin" });
  for (let i = 0; i < 100 && w.shown.length === 0; i += 1) await new Promise((resolve) => setTimeout(resolve, 5));
  assert.equal(w.shown.length, 1);
  assert.deepEqual(labels(w.shown[0].template), ["Reload", "Open in Editor", "Reveal in Explorer"]);
  assert.deepEqual(w.shown[0].options, { window: { id: 1 } });
  w.done();
});
