"use strict";
// asap #245 (ruling preview-fonts FR1–FR14): a previewed page's web fonts load through asap-font://,
// which serves structurally checked fonts alone, and only to the font loader of the token's own page.

const { describe, it, before, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { isFontFile, isFontName } = require("../desktop-browser-types");
const { createFontHandler, previewServers, FONT_MAX_BYTES } = require("../desktop-browser-preview-serve");
const { openPartition } = require("../desktop-browser-partition");
const { createOwnNetwork } = require("../desktop-browser-network");
const { FONT_SCHEME, PREVIEW_SCHEME } = require("../desktop-browser-preview");
const { fakeSession } = require("./support/fake-browser");

const TOKEN = `p${"a".repeat(26)}`;
const OTHER_TOKEN = `p${"b".repeat(26)}`;
const PAGE = `asap-preview://${TOKEN}`;
const FONTS = `asap-font://${TOKEN}`;
const posix = process.platform !== "win32";

function woff(signature, size = 64, claimed = size) {
  const bytes = Buffer.alloc(size);
  bytes.write(signature, 0, "latin1");
  bytes.writeUInt32BE(claimed, 8);
  return bytes;
}

// An sfnt with one record per tag, each table 16 bytes long, right after the directory.
function sfnt(version, tags = ["head", "name"], { tableLength = 16 } = {}) {
  const directoryEnd = 12 + 16 * tags.length;
  const bytes = Buffer.alloc(directoryEnd + 16 * tags.length);
  bytes.writeUInt32BE(version, 0);
  bytes.writeUInt16BE(tags.length, 4);
  tags.forEach((tag, index) => {
    const at = 12 + 16 * index;
    bytes.write(tag, at, "latin1");
    bytes.writeUInt32BE(directoryEnd + 16 * index, at + 8);
    bytes.writeUInt32BE(tableLength, at + 12);
  });
  return bytes;
}

describe("the font structure check (FR8)", () => {
  it("passes WOFF and WOFF2 whose length field is the file size", () => {
    assert.equal(isFontFile("a.woff2", woff("wOF2")), true);
    assert.equal(isFontFile("a.woff", woff("wOFF")), true);
    assert.equal(isFontFile("a.woff2", woff("wOF2", 64, 65)), false, "a truncated download");
    assert.equal(isFontFile("a.woff2", Buffer.from("wOF2\0\0\0\0", "latin1")), false, "shorter than the header");
  });

  it("passes an sfnt (1.0, OTTO, true) whose every table record lies inside the file", () => {
    assert.equal(isFontFile("a.ttf", sfnt(0x00010000)), true);
    assert.equal(isFontFile("a.otf", sfnt(0x4f54544f)), true);
    assert.equal(isFontFile("a.ttf", sfnt(0x74727565)), true);
    assert.equal(isFontFile("a.ttf", sfnt(0x00010000, ["head"], { tableLength: 4096 })), false, "a table past the end");
    assert.equal(isFontFile("a.ttf", sfnt(0x00010000, ["he\nd"])), false, "a tag that is not printable");
    assert.equal(isFontFile("a.ttf", sfnt(0x00010000, [])), false, "no table");
  });

  it("refuses text that merely starts like a font, and a font under a name with no font row", () => {
    assert.equal(isFontFile("a.ttf", Buffer.from("true story: the password is hunter2, and more lines follow")), false);
    assert.equal(isFontFile("a.otf", Buffer.from("OTTO's notes\n".repeat(4))), false);
    assert.equal(isFontFile("a.woff2", Buffer.from('{"leaked":"named like a font"}')), false);
    assert.equal(isFontFile("a.json", woff("wOF2")), false);
    assert.equal(isFontFile("a.bin", sfnt(0x00010000)), false);
    assert.equal(isFontName("A.WOFF2"), true);
    assert.equal(isFontName("a.css"), false);
  });

  it("reads a Uint8Array view without copying past its window", () => {
    const backing = Buffer.concat([Buffer.alloc(7), woff("wOF2")]);
    assert.equal(isFontFile("a.woff2", new Uint8Array(backing.buffer, backing.byteOffset + 7, 64)), true);
  });
});

const ask = (handler, rel, method = "GET") => handler(new Request(`${FONTS}/${rel}`, { method }));

describe("the asap-font handler on a folder token (FR6, FR7, FR10)", () => {
  let top, folder, handler;
  const entries = new Map();
  before(() => {
    top = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "preview-fonts-")));
    folder = path.join(top, "site");
    fs.mkdirSync(path.join(folder, "fonts"), { recursive: true });
    fs.mkdirSync(path.join(folder, ".hidden"));
    fs.writeFileSync(path.join(folder, "fonts", "a.woff2"), woff("wOF2"));
    fs.writeFileSync(path.join(folder, "fonts", "fake.woff2"), '{"leaked":"named like a font"}');
    fs.writeFileSync(path.join(folder, ".hidden", "a.woff2"), woff("wOF2"));
    fs.writeFileSync(path.join(folder, "data.json"), "{}");
    fs.writeFileSync(path.join(top, "up.woff2"), woff("wOF2"));
    fs.writeFileSync(path.join(folder, "big.woff2"), "");
    fs.truncateSync(path.join(folder, "big.woff2"), FONT_MAX_BYTES + 1);
    if (posix) fs.symlinkSync(path.join(top, "up.woff2"), path.join(folder, "fonts", "out.woff2"));
    entries.set(TOKEN, { folder, only: null });
    entries.set(OTHER_TOKEN, { folder, only: "index.html" });
    handler = createFontHandler({ entryOf: (token) => entries.get(token) || null });
  });
  after(() => fs.rmSync(top, { recursive: true, force: true }));

  it("answers a font whole, with its type and ACAO null for the opaque page", async () => {
    const response = await ask(handler, "fonts/a.woff2");
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("content-type"), "font/woff2");
    assert.equal(response.headers.get("access-control-allow-origin"), "null");
    assert.equal(response.headers.get("access-control-allow-credentials"), null);
    assert.equal(response.headers.get("x-content-type-options"), "nosniff");
    assert.deepEqual(Buffer.from(await response.arrayBuffer()), woff("wOF2"));
    assert.equal((await ask(handler, "fonts/a.woff2?v=3")).status, 200, "a cache-busting query (FR15)");
    const head = await ask(handler, "fonts/a.woff2", "HEAD");
    assert.equal(head.status, 200);
    assert.equal(head.headers.get("content-length"), "64");
  });

  it("gives the same 404 to everything that is not a font of the token's folder", async () => {
    const refused = ["fonts/fake.woff2", "data.json", ".hidden/a.woff2", "../up.woff2", "big.woff2", "fonts/none.woff2", "fonts", ""];
    if (posix) refused.push("fonts/out.woff2");
    for (const rel of refused) assert.equal((await ask(handler, rel)).status, 404, rel);
    const other = await createFontHandler({ entryOf: (token) => entries.get(token) || null })(new Request(`asap-font://${OTHER_TOKEN}/fonts/a.woff2`));
    assert.equal(other.status, 404, "a single-file token serves no font");
    const dead = await createFontHandler({ entryOf: () => null })(new Request(`${FONTS}/fonts/a.woff2`));
    assert.equal(dead.status, 404);
    assert.equal((await handler(new Request(`${PAGE}/fonts/a.woff2`))).status, 404, "the preview scheme's URL is not a font URL");
  });

  it("refuses a method other than GET and HEAD", async () => {
    assert.equal((await ask(handler, "fonts/a.woff2", "POST")).status, 405);
  });
});

// A machine token's entry as desktop-browser-preview.js builds it: `cached` and `fetch` pin the item.
function machineEntry(files) {
  const seen = { spent: 0, pinned: 0, fetched: [] };
  const machine = {
    cached: () => null,
    spend: () => { seen.spent += 1; return true; },
    unpin: () => { seen.pinned -= 1; },
    dead: () => false,
  };
  const source = {
    fetch: async (segments) => {
      const key = segments.join("/");
      seen.fetched.push(key);
      if (!(key in files)) return { status: 404 };
      seen.pinned += 1;
      return { item: { type: { contentType: "font/woff2", sandbox: false }, buffer: files[key] } };
    },
  };
  return { seen, entry: { machine, source, only: null } };
}

describe("the asap-font handler on a machine token (FR9)", () => {
  it("reads a font through the source on the token's budget, then unpins it once the body is read", async () => {
    const { seen, entry } = machineEntry({ "fonts/a.woff2": woff("wOF2") });
    const handler = createFontHandler({ entryOf: () => entry });
    const response = await ask(handler, "fonts/a.woff2");
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("access-control-allow-origin"), "null");
    assert.equal((await response.arrayBuffer()).byteLength, 64);
    assert.deepEqual(seen, { spent: 1, pinned: 0, fetched: ["fonts/a.woff2"] });
  });

  it("refuses a machine file that is not a font, unpinned, and asks nothing for a name with no font row", async () => {
    const { seen, entry } = machineEntry({ "fonts/fake.woff2": Buffer.from("not a font at all, just text") });
    const handler = createFontHandler({ entryOf: () => entry });
    assert.equal((await ask(handler, "fonts/fake.woff2")).status, 404);
    assert.equal(seen.pinned, 0);
    assert.equal((await ask(handler, "x.json")).status, 404);
    assert.equal((await ask(handler, ".fonts/a.woff2")).status, 404);
    assert.deepEqual(seen.fetched, ["fonts/fake.woff2"]);
  });
});

const interfaces = () => ({ eth0: [{ cidr: "203.0.113.5/24" }] });
async function partition(preview) {
  const ses = fakeSession();
  const network = createOwnNetwork({ resolveHost: async () => ({ endpoints: [] }), networkInterfaces: interfaces });
  await openPartition({ session: { fromPartition: () => ses }, network, onReport: () => {}, preview });
  return ses;
}
const decide = (ses, details) => new Promise((resolve) => ses.handlers.beforeRequest(details, resolve));
const load = (url, resourceType, top = `${PAGE}/index.html`) => ({ url, resourceType, frame: { url: top, top: { url: top } } });

describe("the partition's font gate (FR3, FR4, FR5)", () => {
  const preview = { ...previewServers({ entryOf: () => null }), boundHere: () => true };

  it("handles asap-font in the web-tab partition, with the font handler (FR3)", async () => {
    const ses = await partition(preview);
    assert.equal(ses.schemes[FONT_SCHEME], preview.serveFont);
    assert.equal(ses.schemes[PREVIEW_SCHEME], preview.serve);
  });

  it("redirects the page's own font load to asap-font, same token and path (FR5)", async () => {
    const ses = await partition(preview);
    assert.deepEqual(await decide(ses, load(`${PAGE}/fonts/a.woff2?v=3`, "font")), { redirectURL: `${FONTS}/fonts/a.woff2?v=3` });
    assert.deepEqual(await decide(ses, load(`${PAGE}/css/a.css`, "stylesheet")), { cancel: false });
    assert.deepEqual(await decide(ses, load(`${PAGE}/fonts/a.woff2`, "xhr")), { cancel: false }, "left to fail as a CORS load on asap-preview");
    assert.deepEqual(await decide(ses, load(`${PAGE}/fonts/a.woff2`, "font", `asap-preview://${OTHER_TOKEN}/index.html`)), { cancel: true });
  });

  it("lets only a font load of the token's own page reach asap-font (FR4)", async () => {
    const ses = await partition(preview);
    assert.deepEqual(await decide(ses, load(`${FONTS}/fonts/a.woff2`, "font")), { cancel: false });
    assert.deepEqual(await decide(ses, load(`${FONTS}/fonts/a.woff2?v=3#x`, "font", `${PAGE}/index.html#top`)), { cancel: false }, "FR15");
    for (const type of ["xhr", "stylesheet", "script", "subFrame", "mainFrame", "image", "media", "other"]) {
      assert.deepEqual(await decide(ses, load(`${FONTS}/fonts/a.woff2`, type)), { cancel: true }, type);
    }
    assert.deepEqual(await decide(ses, load(`${FONTS}/fonts/a.woff2`, "font", `asap-preview://${OTHER_TOKEN}/index.html`)), { cancel: true });
    assert.deepEqual(await decide(ses, load(`${FONTS}/fonts/a.woff2`, "font", "https://example.com/")), { cancel: true });
    assert.deepEqual(await decide(ses, { url: `${FONTS}/fonts/a.woff2`, resourceType: "font", frame: null }), { cancel: true });
    const throwing = { url: `${FONTS}/fonts/a.woff2`, resourceType: "font", get frame() { throw new Error("gone"); } };
    assert.deepEqual(await decide(ses, throwing), { cancel: true });
  });

  it("cancels every asap-font load in a partition with no preview (FR3)", async () => {
    const ses = await partition(null);
    assert.equal(ses.schemes[FONT_SCHEME], undefined);
    assert.deepEqual(await decide(ses, load(`${FONTS}/fonts/a.woff2`, "font")), { cancel: true });
    assert.deepEqual(await decide(ses, load(`${PAGE}/fonts/a.woff2`, "font")), { cancel: true });
  });
});
