"use strict";
// The token kinds ADR 0113 adds beside LP8's folder token: a single-file token (BF24) and a machine
// file held in memory under a reservation (BF13-cap3, cap4, cap7), served by the real handler.

const { describe, it, before, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { createPreviewRegistry, tokenOf, BUFFER_BUDGET } = require("../desktop-browser-preview");
const { createPreviewHandler } = require("../desktop-browser-preview-serve");
const { createFakeClock } = require("./support/fake-clock");

function world() {
  const clock = createFakeClock(1000);
  const previews = createPreviewRegistry({ timers: clock });
  const serve = createPreviewHandler({ entryOf: previews.entryOf });
  const ask = (url, method = "GET") => serve(new Request(url, { method }));
  return { clock, previews, ask };
}
const sibling = (url, name) => url.replace(/\/[^/]*$/u, `/${name}`);
const PDF = Buffer.from("%PDF-1.7\nbody\n%%EOF\n");

describe("a single-file token (BF24)", () => {
  let folder;
  before(() => {
    folder = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "preview-single-")));
    fs.writeFileSync(path.join(folder, "doc.pdf"), PDF);
    fs.writeFileSync(path.join(folder, "next.txt"), "sibling");
  });
  after(() => fs.rmSync(folder, { recursive: true, force: true }));

  it("serves its one file and 404s every other path under it", async () => {
    const { previews, ask } = world();
    const url = previews.mint(folder, "doc.pdf", { single: true });
    const response = await ask(url);
    assert.equal(response.status, 200);
    assert.deepEqual(Buffer.from(await response.arrayBuffer()), PDF);
    assert.equal((await ask(sibling(url, "next.txt"))).status, 404);
  });

  it("leaves a folder token serving its subtree (LP11, HTML only)", async () => {
    const { previews, ask } = world();
    const url = previews.mint(folder, "doc.pdf");
    assert.equal((await ask(sibling(url, "next.txt"))).status, 200);
  });
});

describe("a machine buffer token (BF13-cap3, cap4, cap7)", () => {
  it("serves nothing while pending, then its Buffer with the table's headers, twice", async () => {
    const { previews, ask } = world();
    const pending = previews.reserve(PDF.length);
    assert.equal(previews.size(), 1);
    const url = pending.fill(PDF, "doc.pdf");
    assert.equal(tokenOf(url) !== null, true);
    for (let round = 0; round < 2; round += 1) {
      const response = await ask(url);
      assert.equal(response.headers.get("content-type"), "application/pdf");
      assert.equal(response.headers.get("content-length"), String(PDF.length));
      assert.equal(response.headers.get("cache-control"), "no-store");
      assert.deepEqual(Buffer.from(await response.arrayBuffer()), PDF);
    }
    const head = await ask(url, "HEAD");
    assert.equal(head.status, 200);
    assert.equal(await head.text(), "");
    assert.equal((await ask(sibling(url, "other.pdf"))).status, 404);
  });

  it("answers 404 for a token still being read", async () => {
    const previews = createPreviewRegistry({ randomBytes: () => Buffer.alloc(16) });
    const serve = createPreviewHandler({ entryOf: previews.entryOf });
    previews.reserve(10);
    assert.equal((await serve(new Request(`asap-preview://p${"a".repeat(26)}/a.pdf`))).status, 404);
    previews.killAll();
  });

  it("refuses past the 48 MiB budget without evicting, and frees the bytes when a token dies", () => {
    const { previews } = world();
    const sixteen = 16 << 20;
    assert.equal(BUFFER_BUDGET, 48 << 20);
    const held = [previews.reserve(sixteen), previews.reserve(sixteen), previews.reserve(sixteen)];
    assert.ok(held.every(Boolean));
    assert.equal(previews.reserve(sixteen), null);
    assert.equal(previews.reservedBytes(), 48 << 20);
    held[0].release();
    assert.equal(previews.reservedBytes(), 32 << 20);
    const url = held[1].fill(Buffer.alloc(1), "a.png");
    previews.claim(url, 7);
    previews.releaseTab(7);
    assert.equal(previews.reservedBytes(), 16 << 20);
    assert.ok(previews.reserve(sixteen));
  });

  it("marks a reservation dead when its token dies, and a dead one cannot be filled", async () => {
    const { clock, previews } = world();
    const pending = previews.reserve(4);
    assert.equal(pending.dead(), false);
    previews.killAll();
    assert.equal(pending.dead(), true);
    assert.equal(pending.fill(Buffer.alloc(4), "a.png"), null);
    assert.equal(previews.reservedBytes(), 0);
    const late = previews.reserve(4);
    late.fill(Buffer.alloc(4), "a.png");
    await clock.advance(60 * 1000);
    assert.equal(late.dead(), true);
    assert.equal(previews.reservedBytes(), 0);
  });
});
