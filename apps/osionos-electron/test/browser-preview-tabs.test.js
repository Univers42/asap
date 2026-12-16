"use strict";
// The web tabs' preview path (ADR 0112 LP8, LP9, LP13, LP14, LP19): main mints, the page opens what
// was minted into one tab, and the token lives exactly as long as that tab.

const { describe, it, before, after } = require("node:test");
const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { WEB_IDLE_MS } = require("../desktop-browser");
const { registerBrowserIpc } = require("../desktop-browser-ipc");
const { PREVIEW_SCHEME } = require("../desktop-browser-preview");
const { fakeContents, fakeEvent } = require("./support/fake-browser");
const { world } = require("./support/browser-world");

const originOf = (url) => url.slice(0, url.indexOf("/", "asap-preview://".length));

describe("openPreview and mintPreview", () => {
  let folder;
  before(() => {
    folder = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "preview-tabs-")));
    fs.writeFileSync(path.join(folder, "index.html"), "<p>ok</p>");
  });
  after(() => fs.rmSync(folder, { recursive: true, force: true }));

  const minted = () => {
    const resolved = [];
    const app = new EventEmitter();
    const w = world({ app, resolveHost: async (host) => { resolved.push(host); return { endpoints: [] }; } });
    return { w, app, resolved, url: w.tabs.mintPreview(folder, "index.html") };
  };

  it("opens a minted URL into the tab without resolving or adding an owner host (LP8, LP14)", async () => {
    const { w, resolved, url } = minted();
    assert.match(url, /^asap-preview:\/\/p[a-z2-7]{26}\/index\.html$/u);
    assert.deepEqual(await w.tabs.openPreview("t1", url), { ok: true, url });
    assert.deepEqual(w.made[0].webContents.loads, [url]);
    assert.deepEqual(resolved, []);
  });

  it("refuses a typed preview URL on the address bar and search paths (LP13)", async () => {
    const { w, url } = minted();
    assert.deepEqual(await w.tabs.open("t1", url), { ok: false, reason: "refused-scheme" });
    assert.deepEqual(await w.tabs.search("t1", `${url}?q={query}`, "x"), { ok: false, reason: "refused-template" });
    assert.equal(w.made.length, 0);
  });

  it("answers ended, refused-scheme or off and loads nothing", async () => {
    const { w, url } = minted();
    assert.deepEqual(await w.tabs.openPreview("bad id", url), { ok: false, reason: "off" });
    assert.deepEqual(await w.tabs.openPreview("t1", "https://example.com/"), { ok: false, reason: "refused-scheme" });
    assert.deepEqual(await w.tabs.openPreview("t1", `${url}?x=1`), { ok: false, reason: "refused-scheme" });
    await w.clock.advance(60_000);
    assert.deepEqual(await w.tabs.openPreview("t1", url), { ok: false, reason: "ended" });
    assert.equal(w.made.length, 0);
  });

  it("binds the token to the first tab; another tab is refused (LP9)", async () => {
    const { w, url } = minted();
    assert.equal((await w.tabs.openPreview("t1", url)).ok, true);
    assert.deepEqual(await w.tabs.openPreview("t2", url), { ok: false, reason: "refused-scheme" });
    assert.equal((await w.tabs.openPreview("t1", url)).ok, true, "the same tab opens it again");
  });

  it("keeps the binding when WM3 retires the view, and ends it when the tab closes (LP9)", async () => {
    const { w, url } = minted();
    await w.tabs.openPreview("t1", url);
    await w.clock.advance(WEB_IDLE_MS + 1);
    assert.equal(w.made[0].webContents.closed, true, "the idle view was retired");
    assert.deepEqual(await w.tabs.openPreview("t1", url), { ok: true, url });
    w.tabs.close("t1");
    assert.deepEqual(await w.tabs.openPreview("t1", url), { ok: false, reason: "ended" });
    assert.deepEqual(w.ses.cleared, [{ origin: originOf(url) }]);
  });

  it("ends every token when the main window closes or the app quits (LP9)", async () => {
    const { w, url } = minted();
    await w.tabs.openPreview("t1", url);
    const other = w.tabs.mintPreview(folder, "index.html");
    w.win.emit("closed");
    assert.deepEqual(await w.tabs.openPreview("t1", url), { ok: false, reason: "ended" });
    assert.deepEqual(await w.tabs.openPreview("t1", other), { ok: false, reason: "ended" });
    const second = minted();
    await second.w.tabs.openPreview("t1", second.url);
    second.app.emit("before-quit");
    assert.deepEqual(await second.w.tabs.openPreview("t1", second.url), { ok: false, reason: "ended" });
  });

  it("serves the bound tab through the partition's handler and cancels every other asker (LP7, LP17)", async () => {
    const { w, url } = minted();
    await w.tabs.openPreview("t1", url);
    const response = await w.ses.schemes[PREVIEW_SCHEME](new Request(url));
    assert.equal(await response.text(), "<p>ok</p>");
    const decide = (details) => new Promise((resolve) => w.ses.handlers.beforeRequest(details, resolve));
    assert.deepEqual(await decide({ url, resourceType: "mainFrame", webContents: w.made[0].webContents }), { cancel: false });
    assert.deepEqual(await decide({ url, resourceType: "mainFrame", webContents: fakeContents() }), { cancel: true });
  });

  it("still cancels a download in a preview tab (LP19)", async () => {
    const { w, url } = minted();
    await w.tabs.openPreview("t1", url);
    const event = fakeEvent();
    w.ses.events["will-download"](event, {}, w.made[0].webContents);
    assert.equal(event.prevented, true);
  });
});

describe("the browser:preview channel (LP13)", () => {
  const wired = (allowed) => {
    const handles = {};
    const calls = [];
    const tabs = { openPreview: async (...args) => { calls.push(args); return { ok: true, url: args[1] }; } };
    registerBrowserIpc({ handle: (name, fn) => { handles[name] = fn; }, on: () => {} }, tabs, () => allowed);
    return { handles, calls };
  };

  it("forwards the main window's top frame and refuses any other sender", async () => {
    const yes = wired(true);
    assert.deepEqual(await yes.handles["browser:preview"]({}, "t1", "asap-preview://x/"), { ok: true, url: "asap-preview://x/" });
    assert.deepEqual(yes.calls, [["t1", "asap-preview://x/", { live: false }]]);
    const no = wired(false);
    assert.deepEqual(await no.handles["browser:preview"]({}, "t1", "asap-preview://x/"), { ok: false, reason: "off" });
    assert.deepEqual(no.calls, []);
  });
});
