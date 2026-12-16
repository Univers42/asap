"use strict";
// The preview's guards in the web-tab partition and view (ADR 0112 LP7, LP15, LP17, LP18): a token
// is reached only from its own page, and BM1/BM2 still hold for that page.

const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { openPartition } = require("../desktop-browser-partition");
const { createOwnNetwork } = require("../desktop-browser-network");
const { guardView } = require("../desktop-browser-view");
const { isOwnNetworkHost } = require("../desktop-browser-url");
const { PREVIEW_SCHEME, FONT_SCHEME, createPreviewRegistry } = require("../desktop-browser-preview");
const { createPreviewHandler } = require("../desktop-browser-preview-serve");
const { fakeSession, fakeContents, fakeEvent } = require("./support/fake-browser");

const T = `asap-preview://p${"a".repeat(26)}`;
const U = `asap-preview://p${"b".repeat(26)}`;
const VIEWER = "chrome-extension://mhjfbmdgcfjbbpaeojofohoefgiehjai/index.html";
const interfaces = () => ({ eth0: [{ cidr: "203.0.113.5/24" }] });

async function partition({ preview, resolveHost = async () => ({ endpoints: [{ address: "192.168.1.9" }] }) } = {}) {
  const ses = fakeSession();
  const network = createOwnNetwork({ resolveHost, networkInterfaces: interfaces });
  await openPartition({ session: { fromPartition: () => ses }, network, onReport: () => {}, preview });
  return ses;
}
const decide = (ses, details) => new Promise((resolve) => ses.handlers.beforeRequest(details, resolve));
const sub = (url, page, top = page) => ({ url, resourceType: "image", frame: { url: page, top: { url: top } } });

describe("the preview scheme in the partition (LP7, LP17)", () => {
  const owner = fakeContents();
  const preview = { serve: async () => new Response("x"), serveFont: async () => new Response("f"), boundHere: (contents, url) => contents === owner && url.startsWith(`${T}/`) };

  it("registers the handler on the web-tab partition only, when openPartition runs (LP7)", async () => {
    const ses = await partition({ preview });
    assert.equal(ses.schemes[PREVIEW_SCHEME], preview.serve);
    const sources = fs.readdirSync(path.join(__dirname, "..")).filter((name) => name.endsWith(".js"));
    const handlers = sources.filter((name) => /protocol\.handle\(\s*PREVIEW_SCHEME/u.test(fs.readFileSync(path.join(__dirname, "..", name), "utf8")));
    assert.deepEqual(handlers, ["desktop-browser-partition.js"]);
    const fontHandlers = sources.filter((name) => /protocol\.handle\(\s*(FONT_SCHEME|"asap-font")/u.test(fs.readFileSync(path.join(__dirname, "..", name), "utf8")));
    assert.deepEqual(fontHandlers, ["desktop-browser-partition.js"]);
  });

  it("registers it once when the partition opens again after a failure", async () => {
    const ses = fakeSession();
    ses.protocol.handle(PREVIEW_SCHEME, preview.serve);
    ses.protocol.handle(FONT_SCHEME, preview.serveFont);
    ses.protocol.handle = () => { throw new Error("already handled"); };
    const network = createOwnNetwork({ resolveHost: async () => ({ endpoints: [] }), networkInterfaces: interfaces });
    await openPartition({ session: { fromPartition: () => ses }, network, onReport: () => {}, preview });
  });

  it("lets a main frame through only into the tab the token is bound to", async () => {
    const ses = await partition({ preview });
    const page = { url: `${T}/index.html`, resourceType: "mainFrame" };
    assert.deepEqual(await decide(ses, { ...page, webContents: owner }), { cancel: false });
    assert.deepEqual(await decide(ses, { ...page, webContents: fakeContents() }), { cancel: true });
    assert.deepEqual(await decide(ses, { url: `${U}/index.html`, resourceType: "mainFrame", webContents: owner }), { cancel: true });
  });

  it("lets a subresource through only when the asking frame's top has the same token", async () => {
    const ses = await partition({ preview });
    assert.deepEqual(await decide(ses, sub(`${T}/a.css`, `${T}/index.html`)), { cancel: false });
    assert.deepEqual(await decide(ses, sub(`${T}/doc.pdf`, VIEWER, `${T}/doc.pdf`)), { cancel: false }, "the viewer inside the preview");
    for (const [page, top] of [["https://evil.example/", "https://evil.example/"], [`${U}/x.html`, `${U}/x.html`], [`${T}/frame.html`, "https://evil.example/"]]) {
      assert.deepEqual(await decide(ses, sub(`${T}/a.png`, page, top)), { cancel: true }, `${page} in ${top}`);
    }
  });

  it("cancels when the asking frame is gone or unreadable", async () => {
    const ses = await partition({ preview });
    assert.deepEqual(await decide(ses, { url: `${T}/a.png`, resourceType: "image", frame: null }), { cancel: true });
    const gone = { get url() { throw new Error("destroyed"); } };
    assert.deepEqual(await decide(ses, { url: `${T}/a.png`, resourceType: "image", frame: gone }), { cancel: true });
  });

  it("cancels every preview request when no preview was given", async () => {
    const ses = await partition();
    assert.equal(PREVIEW_SCHEME in ses.schemes, false);
    assert.deepEqual(await decide(ses, sub(`${T}/a.css`, `${T}/index.html`)), { cancel: true });
  });

  it("still cancels a preview page's request to loopback or the LAN (BM1)", async () => {
    const ses = await partition({ preview });
    for (const url of ["http://127.0.0.1:8080/", "http://192.168.1.1/", "http://[::1]/"]) {
      assert.deepEqual(await decide(ses, sub(url, `${T}/index.html`)), { cancel: true }, url);
    }
    assert.deepEqual(await decide(ses, { url: "http://router.example/", resourceType: "mainFrame", webContents: owner }), { cancel: true }, "a LAN main frame");
  });

  it("cancels loopback and LAN requests from a machine page too, while its own assets pass (BF41)", async () => {
    const registry = createPreviewRegistry();
    const page = registry.mintSource({ fetch: async () => ({ status: 404 }) }, "index.html");
    assert.equal(registry.claim(page, 7), true);
    const ses = await partition({ preview: {
      serve: createPreviewHandler({ entryOf: registry.entryOf }),
      boundHere: (contents, url) => contents === owner && registry.isBoundTo(url, 7),
    } });
    const base = page.slice(0, page.lastIndexOf("/"));
    assert.deepEqual(await decide(ses, sub(`${base}/css/a.css`, page)), { cancel: false });
    for (const url of ["http://127.0.0.1:8080/", "http://192.168.1.1/", "http://[::1]/"]) {
      assert.deepEqual(await decide(ses, sub(url, page)), { cancel: true }, url);
    }
    registry.killAll();
  });
});

function guarded(committed) {
  const wc = fakeContents();
  wc.url = committed;
  const loads = [];
  guardView(wc, {
    chainUrl: () => committed, advanceChain: () => {}, isOwnNetwork: isOwnNetworkHost,
    load: (url) => { loads.push(url); return true; }, report: () => {},
    isShown: () => false, mainContents: () => fakeContents(), onChord: () => {}, onCrash: () => {}, platform: "linux",
  });
  return { wc, loads };
}
const refused = (wc, name, fields) => {
  const event = fakeEvent(fields);
  wc.emit(name, event, fields.url);
  return event.prevented;
};

describe("the view's preview rules (LP15, LP18)", () => {
  it("refuses an https page's link, form, location= and 302 to a preview, even holding its token", () => {
    const { wc, loads } = guarded("https://evil.example/");
    for (const name of ["will-navigate", "will-frame-navigate", "will-redirect"]) {
      assert.equal(refused(wc, name, { url: `${T}/index.html`, isMainFrame: true }), true, name);
    }
    assert.equal(refused(wc, "will-frame-navigate", { url: `${T}/index.html`, isMainFrame: false }), true, "an iframe");
    assert.deepEqual(wc.openHandler({ url: `${T}/index.html`, referrer: { url: `${T}/index.html` } }), { action: "deny" });
    assert.deepEqual(loads, [], "window.open never loads a preview");
  });

  it("lets a preview move inside its own token, never into another", () => {
    const { wc } = guarded(`${T}/index.html`);
    assert.equal(refused(wc, "will-navigate", { url: `${T}/page2.html`, isMainFrame: true }), false);
    assert.equal(refused(wc, "will-frame-navigate", { url: `${T}/inner.html`, isMainFrame: false }), false);
    assert.equal(refused(wc, "will-navigate", { url: `${U}/index.html`, isMainFrame: true }), true);
    assert.equal(refused(wc, "will-navigate", { url: "http://192.168.1.1/", isMainFrame: true }), true, "BM2 for a preview page");
  });

  it("admits the PDF viewer only as a subframe of an admitted parent (LP18)", () => {
    const viewerIn = (parentUrl) => ({ url: VIEWER, isMainFrame: false, frame: { parent: { url: parentUrl } } });
    const https = guarded("https://example.com/doc.pdf");
    assert.equal(refused(https.wc, "will-frame-navigate", viewerIn("https://example.com/doc.pdf")), false);
    const own = guarded(`${T}/doc.pdf`);
    assert.equal(refused(own.wc, "will-frame-navigate", viewerIn(`${T}/doc.pdf`)), false);
    assert.equal(refused(own.wc, "will-frame-navigate", viewerIn(`${U}/doc.pdf`)), true, "another token's parent");
    assert.equal(refused(own.wc, "will-frame-navigate", viewerIn("chrome://settings/")), true);
    assert.equal(refused(own.wc, "will-frame-navigate", { url: VIEWER, isMainFrame: false, frame: { parent: null } }), true);
    assert.equal(refused(own.wc, "will-frame-navigate", { url: VIEWER, isMainFrame: false, frame: { get parent() { throw new Error("gone"); } } }), true);
    assert.equal(refused(own.wc, "will-navigate", { url: VIEWER, isMainFrame: true }), true, "never a main frame");
    const other = { url: "chrome-extension://aaaabbbbccccddddeeeeffffgggghhhh/index.html", isMainFrame: false, frame: { parent: { url: `${T}/doc.pdf` } } };
    assert.equal(refused(own.wc, "will-frame-navigate", other), true, "another extension id");
  });

  // Measured in Electron 44 (real harness, 2026-12-14): the viewer's plugin frame navigates to
  // chrome-extension://<viewer>/<uuid> under the viewer's index.html, and refusing it leaves every PDF loading.
  it("admits the viewer's own plugin frame when the page above the viewer is admitted (LP18)", () => {
    const stream = "chrome-extension://mhjfbmdgcfjbbpaeojofohoefgiehjai/7dc28763-e4fa-4594-acf9-d3b44e69d416";
    const pluginUnder = (pageUrl) => ({ url: stream, isMainFrame: false, frame: { parent: { url: VIEWER, parent: { url: pageUrl } } } });
    const https = guarded("https://example.com/doc.pdf");
    assert.equal(refused(https.wc, "will-frame-navigate", pluginUnder("https://example.com/doc.pdf")), false);
    const own = guarded(`${T}/doc.pdf`);
    assert.equal(refused(own.wc, "will-frame-navigate", pluginUnder(`${T}/doc.pdf`)), false);
    assert.equal(refused(own.wc, "will-frame-navigate", pluginUnder(`${U}/doc.pdf`)), true, "another token above the viewer");
    assert.equal(refused(own.wc, "will-frame-navigate", { url: stream, isMainFrame: false, frame: { parent: { url: VIEWER, parent: null } } }), true, "a viewer with nothing above it");
  });
});
