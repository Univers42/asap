"use strict";
// asap #242: a live preview of a machine page has no watcher; the app's own save of a file under the
// page's folder on that machine reloads it, through the same pace and cache refresh as a local page.
const test = require("node:test");
const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const { createPreviewRegistry } = require("../desktop-browser-preview.js");
const { createPreviewLive } = require("../desktop-preview-live.js");
const { createFakeClock } = require("./support/fake-clock");

function world() {
  const clock = createFakeClock(1000);
  const previews = createPreviewRegistry({ timers: clock });
  const source = { fetch: async () => ({ notFound: true }), scope: { machine: "m1", folder: "/home/u/site" } };
  const url = previews.mintSource(source, "index.html");
  const tab = { id: "t1" };
  previews.claim(url, tab.id);
  const wc = new EventEmitter();
  Object.assign(wc, {
    reloads: 0, destroyed: false,
    getURL: () => url,
    isDestroyed: () => wc.destroyed,
    reload: () => { wc.reloads += 1; setImmediate(() => wc.emit("did-stop-loading")); },
    executeJavaScriptInIsolatedWorld: async () => ({ x: 0, y: 0 }),
  });
  const watched = [];
  const live = createPreviewLive({ previews, timers: clock, now: clock.now, watch: (...args) => { watched.push(args); }, contentsOf: () => (wc.destroyed ? null : wc) });
  return { clock, url, tab, wc, watched, live };
}

test("#242: a save under the page's folder on its machine reloads once for a burst, with no watcher", async () => {
  const w = world();
  w.live.follow(w.tab, w.url);
  assert.equal(w.watched.length, 0, "no remote watcher");
  for (const path of ["/home/u/site/index.html", "/home/u/site/css/site.css", "/home/u/site/index.html"]) w.live.saved({ machine: "m1", path });
  await w.clock.advance(1000);
  assert.equal(w.wc.reloads, 1);
});

test("#242: another machine, a path outside the folder, a hidden file, a save temp and a forgotten tab reload nothing", async () => {
  const w = world();
  w.live.follow(w.tab, w.url);
  for (const [machine, path] of [["m2", "/home/u/site/index.html"], ["m1", "/home/u/other/index.html"], ["m1", "/home/u/site-2/a.html"],
    ["m1", "/home/u/site/.git/HEAD"], ["m1", "/home/u/site/index.html.asap-tmp"], ["m1", "/home/u/site"], ["m1", null]]) w.live.saved({ machine, path });
  await w.clock.advance(1000);
  assert.equal(w.wc.reloads, 0);
  w.live.forget(w.tab.id);
  w.live.saved({ machine: "m1", path: "/home/u/site/index.html" });
  await w.clock.advance(1000);
  assert.equal(w.wc.reloads, 0);
});

test("#242: a machine page opened without live follows nothing", async () => {
  const w = world();
  w.live.saved({ machine: "m1", path: "/home/u/site/index.html" });
  await w.clock.advance(1000);
  assert.equal(w.wc.reloads, 0);
});
