"use strict";
// The one type table (ADR 0113 BF5, BF6, BF8): serve's headers come from it, and the sniff only
// confirms what the extension chose.

const { describe, it, before, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { TYPES, OTHER, typeOf, browserTypeOf, sniffConfirms } = require("../desktop-browser-types");
const { createPreviewHandler } = require("../desktop-browser-preview-serve");

const TOKEN = `p${"a".repeat(26)}`;
const SANDBOX = "sandbox allow-scripts allow-forms";
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13]);

describe("the type table (BF5, BF8)", () => {
  it("keys by lowercase extension, so X.PDF is a PDF", () => {
    assert.equal(typeOf("X.PDF"), TYPES.pdf);
    assert.equal(browserTypeOf("Report.Pdf").kind, "pdf");
    assert.equal(typeOf("noext"), OTHER);
  });

  it("names pdf, html, svg and raster images as the browser kinds, never media or assets", () => {
    for (const name of ["a.pdf", "a.html", "a.htm", "a.xhtml", "a.svg", "a.png", "a.jpg", "a.jpeg", "a.gif", "a.webp"]) {
      assert.ok(browserTypeOf(name), name);
    }
    for (const name of ["a.mp4", "a.mp3", "a.css", "a.js", "a.txt", "a.avif", "a.bin"]) assert.equal(browserTypeOf(name), null, name);
  });

  it("sandboxes every row but the PDF (LP1, LP2)", () => {
    for (const [ext, type] of Object.entries(TYPES)) assert.equal(type.sandbox, ext !== "pdf", ext);
    assert.equal(OTHER.sandbox, true);
  });
});

describe("serve takes every Content-Type and CSP from the table (BF5, BF23)", () => {
  let folder, handler;
  before(() => {
    folder = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "preview-types-")));
    for (const ext of [...Object.keys(TYPES), "unknownext"]) fs.writeFileSync(path.join(folder, `f.${ext}`), "x");
    handler = createPreviewHandler({ folderOf: (token) => (token === TOKEN ? folder : null) });
  });
  after(() => fs.rmSync(folder, { recursive: true, force: true }));

  it("answers each extension with its row's type and sandbox", async () => {
    for (const ext of [...Object.keys(TYPES), "unknownext"]) {
      const response = await handler(new Request(`asap-preview://${TOKEN}/f.${ext}`));
      const type = typeOf(`f.${ext}`);
      assert.equal(response.headers.get("content-type"), type.contentType, ext);
      assert.equal(response.headers.get("content-security-policy"), type.sandbox ? SANDBOX : null, ext);
      await response.arrayBuffer();
    }
  });
});

describe("the sniff confirms, never upgrades (BF6)", () => {
  it("needs %PDF- within the first 1024 bytes for a .pdf", () => {
    assert.equal(sniffConfirms("a.pdf", Buffer.from("%PDF-1.7\n")), true);
    assert.equal(sniffConfirms("a.pdf", Buffer.concat([Buffer.alloc(1000, 32), Buffer.from("%PDF-1.4")])), true);
    assert.equal(sniffConfirms("a.pdf", Buffer.concat([Buffer.alloc(1024, 32), Buffer.from("%PDF-1.4")])), false);
    assert.equal(sniffConfirms("a.pdf", Buffer.from("<html><script>alert(1)</script>")), false);
  });

  it("needs each raster image's own signature", () => {
    assert.equal(sniffConfirms("a.png", PNG), true);
    assert.equal(sniffConfirms("a.jpg", Buffer.from([0xff, 0xd8, 0xff, 0xe0])), true);
    assert.equal(sniffConfirms("a.gif", Buffer.from("GIF89a....")), true);
    assert.equal(sniffConfirms("a.webp", Buffer.from("RIFF\0\0\0\0WEBPVP8 ")), true);
    assert.equal(sniffConfirms("a.gif", PNG), false);
    assert.equal(sniffConfirms("a.webp", Buffer.from("RIFF\0\0\0\0WAVEfmt ")), false);
  });

  it("refuses the polyglots: an HTML body and an SVG named .png", () => {
    assert.equal(sniffConfirms("a.png", Buffer.from("<!doctype html><script>alert(1)</script>")), false);
    assert.equal(sniffConfirms("a.png", Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>')), false);
  });

  it("keeps a PDF with an HTML prefix named .html as sandboxed HTML", () => {
    const bytes = Buffer.from("<html><body>hi</body></html>\n%PDF-1.7\n");
    assert.equal(sniffConfirms("a.html", bytes), true);
    assert.equal(browserTypeOf("a.html").kind, "html");
    assert.equal(browserTypeOf("a.html").sandbox, true);
  });

  it("never confirms a type that is not a browser type", () => {
    assert.equal(sniffConfirms("a.txt", Buffer.from("%PDF-1.7")), false);
  });
});
