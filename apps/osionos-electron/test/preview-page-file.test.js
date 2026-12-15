"use strict";
// ADR 0112 HL11: the file a preview page's menu acts on comes from the tab's own top URL, resolved
// through LP4 exactly as the serve handler would, never from anything the page put in the menu.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { createPreviewRegistry } = require("../desktop-browser-preview.js");
const { pageFileOf } = require("../desktop-browser-preview-serve.js");

function site() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pv-page-"));
  fs.mkdirSync(path.join(dir, "sub"));
  fs.writeFileSync(path.join(dir, "page.html"), "<p>hi</p>");
  fs.writeFileSync(path.join(dir, "sub", "two.html"), "<p>two</p>");
  fs.symlinkSync("/etc/passwd", path.join(dir, "out.html"));
  return dir;
}

test("HL11: a folder page names its file relative to the token's folder, LP4-checked", async (t) => {
  const dir = site();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const previews = createPreviewRegistry();
  const url = previews.mint(dir, "page.html");
  const page = await pageFileOf(url, previews.entryOf);
  assert.deepEqual({ rel: page.rel, real: page.real, machine: page.machine }, { rel: "page.html", real: fs.realpathSync.native(path.join(dir, "page.html")), machine: false });
  const token = url.slice("asap-preview://".length).split("/")[0];
  assert.equal((await pageFileOf(`asap-preview://${token}/sub/two.html`, previews.entryOf)).rel, "sub/two.html");
  for (const bad of ["out.html", "missing.html", "sub/..%2fpage.html", "../page.html", ""]) {
    assert.equal(await pageFileOf(`asap-preview://${token}/${bad}`, previews.entryOf), null, bad);
  }
  previews.killAll();
});

test("HL11: another token, a file URL or a dead token names no file", async () => {
  const previews = createPreviewRegistry();
  for (const url of ["file:///etc/passwd", "asap-preview://paaaaaaaaaaaaaaaaaaaaaaaaaa/x", "https://example.com/page.html", null]) {
    assert.equal(await pageFileOf(url, previews.entryOf), null, String(url));
  }
});

test("a single-file token names only its own file; buffer and machine tokens name it without a path", async () => {
  const previews = createPreviewRegistry();
  const single = previews.mint("/nowhere", "doc.pdf", { single: true });
  const token = single.slice("asap-preview://".length).split("/")[0];
  assert.equal(await pageFileOf(`asap-preview://${token}/other.pdf`, previews.entryOf), null);
  const source = previews.mintSource({ fetch: async () => null }, "index.html");
  const machine = await pageFileOf(source, previews.entryOf);
  assert.deepEqual(machine, { rel: "index.html", real: null, buffer: null, machine: true });
  const sourceToken = source.slice("asap-preview://".length).split("/")[0];
  assert.equal(await pageFileOf(`asap-preview://${sourceToken}/.env`, previews.entryOf), null);
  previews.killAll();
});
