"use strict";
// ADR 0112 HL4-HL10 wired: a live preview tab reloads when its file changes on disk (HL8), through
// the pace (HL6), with a refresh by its own tab (HL4) and its scroll kept (HL10).
const test = require("node:test");
const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const { createPreviewRegistry, tokenOf } = require("../desktop-browser-preview.js");
const { createPreviewLive, isWatchedChange } = require("../desktop-preview-live.js");
const { createFakeClock } = require("./support/fake-clock");

function fakeContents(url) {
  const wc = new EventEmitter();
  Object.assign(wc, {
    url, reloads: 0, scripts: [], destroyed: false,
    getURL: () => wc.url,
    isDestroyed: () => wc.destroyed,
    reload: () => { wc.reloads += 1; setImmediate(() => wc.emit("did-stop-loading")); },
    executeJavaScriptInIsolatedWorld: async (world, sources) => { wc.scripts.push(sources[0].code); return { x: 0, y: 420 }; },
  });
  return wc;
}

function world({ folder = "/srv/site", name = "page.html", single = false, report } = {}) {
  const clock = createFakeClock(1000);
  const previews = createPreviewRegistry({ timers: clock });
  const url = previews.mint(folder, name, { single });
  const tab = { id: "t1" };
  previews.claim(url, tab.id);
  const wc = fakeContents(url);
  const watchers = [];
  const watch = (dir, options, listener) => {
    const watcher = new EventEmitter();
    Object.assign(watcher, { dir, options, listener, closed: false, close: () => { watcher.closed = true; } });
    watchers.push(watcher);
    return watcher;
  };
  const live = createPreviewLive({ previews, timers: clock, now: clock.now, watch, report, contentsOf: () => (wc.destroyed ? null : wc) });
  return { clock, previews, url, tab, wc, watchers, live };
}

test("HL8: a folder token watches its root recursively and reloads once for a burst of saves", async () => {
  const w = world();
  w.live.follow(w.tab, w.url);
  assert.equal(w.watchers.length, 1);
  assert.equal(w.watchers[0].dir, "/srv/site");
  assert.equal(w.watchers[0].options.recursive, true);
  for (const name of ["page.html", "page.html", "css/site.css"]) w.watchers[0].listener("change", name);
  await w.clock.advance(1000);
  assert.equal(w.wc.reloads, 1);
  assert.equal(w.wc.scripts.length, 2, "captured, then restored");
  assert.match(w.wc.scripts[1], /\(0,420\)\s*$/u);
});

test("HL8: a single-file token watches its folder flat and reloads only for its own file", async () => {
  const w = world({ name: "doc.pdf", single: true });
  w.live.follow(w.tab, w.url);
  assert.equal(w.watchers[0].options.recursive, false);
  w.watchers[0].listener("change", "other.pdf");
  await w.clock.advance(1000);
  assert.equal(w.wc.reloads, 0);
  w.watchers[0].listener("rename", "doc.pdf");
  await w.clock.advance(1000);
  assert.equal(w.wc.reloads, 1);
});

test("HL8: private names and the app's save temps never trigger a reload", () => {
  for (const name of [".git/index", "a/.env", "page.html.asap-tmp", ".page.html.swp"]) assert.equal(isWatchedChange(name, null), false, name);
  for (const name of ["page.html", "css/site.css", "", null]) assert.equal(isWatchedChange(name, null), true, String(name));
  assert.equal(isWatchedChange("", "doc.pdf"), false);
});

test("HL4: a tab that does not own the token reloads nothing; forget() closes the watcher", async () => {
  const w = world();
  const other = { id: "t2" };
  w.live.reload(other);
  await w.clock.advance(1000);
  assert.equal(w.wc.reloads, 0);
  w.live.follow(w.tab, w.url);
  w.live.forget(w.tab.id);
  assert.equal(w.watchers[0].closed, true);
  w.watchers[0].listener("change", "page.html");
  await w.clock.advance(1000);
  assert.equal(w.wc.reloads, 0);
});

test("HL10: the scroll is restored only when the reload kept the URL", async () => {
  const w = world();
  w.wc.reload = () => { w.wc.reloads += 1; w.wc.url = `${w.url.slice(0, w.url.lastIndexOf("/"))}/other.html`; setImmediate(() => w.wc.emit("did-stop-loading")); };
  w.live.reload(w.tab);
  await w.clock.advance(1000);
  assert.equal(w.wc.reloads, 1);
  assert.equal(w.wc.scripts.length, 1, "captured, not restored");
});

test("a machine or buffer token has no folder to watch", () => {
  const clock = createFakeClock(0);
  const previews = createPreviewRegistry({ timers: clock });
  const url = previews.mintSource({ fetch: async () => ({ status: 404 }) }, "index.html");
  const watched = [];
  const live = createPreviewLive({ previews, timers: clock, now: clock.now, watch: (...args) => { watched.push(args); }, contentsOf: () => null });
  live.follow({ id: "t" }, url);
  assert.deepEqual(watched, []);
  assert.equal(tokenOf(url) !== null, true);
  previews.killAll();
});

test("a watch the platform refuses leaves the tab without live reload, never throws", () => {
  const clock = createFakeClock(0);
  const previews = createPreviewRegistry({ timers: clock });
  const url = previews.mint("/gone", "page.html");
  const reports = [];
  const live = createPreviewLive({ previews, timers: clock, now: clock.now, watch: () => { throw Object.assign(new Error("ENOENT"), { code: "ENOENT" }); }, contentsOf: () => null, report: (error) => reports.push(error.code) });
  live.follow({ id: "t" }, url);
  assert.deepEqual(reports, ["ENOENT"]);
  previews.killAll();
});

test("reload answers true for a preview tab and false for a web page, so the toolbar can fall back", async () => {
  const w = world();
  assert.equal(w.live.reload(w.tab), true);
  await w.clock.advance(1000);
  assert.equal(w.wc.reloads, 1);
  w.wc.url = "https://example.com/";
  assert.equal(w.live.reload(w.tab), false);
  w.wc.destroyed = true;
  assert.equal(w.live.reload(w.tab), false);
});

test("HL10: the scroll goes back as soon as the page has loaded, not when its last frame stops", async () => {
  const w = world();
  w.wc.reload = () => { w.wc.reloads += 1; setImmediate(() => w.wc.emit("did-finish-load")); };
  w.live.reload(w.tab);
  await w.clock.advance(1000);
  assert.equal(w.wc.scripts.length, 2, "restored without waiting out the stop timer");
  assert.equal(w.wc.listenerCount("did-finish-load") + w.wc.listenerCount("did-stop-loading"), 0);
});

test("HL10: a capture or restore that fails is reported, not swallowed", async () => {
  const reports = [];
  const w = world({ report: (error) => reports.push(error.message) });
  w.wc.executeJavaScriptInIsolatedWorld = async () => { throw new Error("world gone"); };
  w.live.reload(w.tab);
  await w.clock.advance(1000);
  assert.equal(w.wc.reloads, 1);
  assert.deepEqual(reports, ["world gone"]);
});
