"use strict";
// The web tabs wire the live follow and the preview page's menu (ADR 0112 HL5, HL6, HL8, HL11, HL12):
// a preview's reload goes through the pace, a live open watches its folder until the tab or window
// ends, and the native menu exists only for a tab on its own preview.

const { describe, it, before, after } = require("node:test");
const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { registerBrowserIpc } = require("../desktop-browser-ipc");
const { flush } = require("./support/fake-clock");
const { world } = require("./support/browser-world");

function fakeWatch() {
  const watched = [];
  const watch = (folder, options, onChange) => {
    const watcher = new EventEmitter();
    watcher.closed = false;
    watcher.close = () => { watcher.closed = true; };
    watched.push({ folder, options, onChange, watcher });
    return watcher;
  };
  return { watch, watched };
}

function fakeUi() {
  const built = [];
  return { built, ui: { Menu: { buildFromTemplate: (template) => { built.push(template); return { once: () => {}, popup: () => {} }; } }, clipboard: {}, dialog: {} } };
}

// A reload that finishes at once, so the pace's one-in-flight lets the next start.
function finishingReloads(wc) {
  const base = wc.reload.bind(wc);
  wc.reload = () => { base(); wc.emit("did-stop-loading"); };
  return wc;
}

describe("the live preview and the page menu in the web tabs", () => {
  let folder;
  before(() => {
    folder = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "preview-live-wiring-")));
    fs.writeFileSync(path.join(folder, "index.html"), "<p>ok</p>");
  });
  after(() => fs.rmSync(folder, { recursive: true, force: true }));

  const opened = async (options) => {
    const files = fakeWatch();
    const menu = fakeUi();
    const w = world({ watch: files.watch, ui: menu.ui });
    const url = w.tabs.mintPreview(folder, "index.html");
    assert.equal((await w.tabs.openPreview("t1", url, options)).ok, true);
    return { w, url, files, menu, wc: finishingReloads(w.made[0].webContents) };
  };

  it("routes a preview tab's toolbar reload through the pace and a web page's straight to the view (HL6)", async () => {
    const { w, wc } = await opened();
    for (let i = 0; i < 3; i += 1) w.tabs.act("t1", "reload");
    await flush();
    assert.equal(wc.reloads, 1, "the other two wait as one trailing reload");
    await w.clock.advance(300);
    assert.equal(wc.reloads, 2);
    await w.tabs.open("t2", "https://example.com/");
    const web = w.made[1].webContents;
    for (let i = 0; i < 3; i += 1) w.tabs.act("t2", "reload");
    assert.equal(web.reloads, 3);
  });

  it("refreshPreview answers true only for a tab on a preview, and 100 calls in 1 s reload at most 4 times (HL5, HL6)", async () => {
    const { w, wc } = await opened();
    assert.equal(w.tabs.refreshPreview("bad id"), false);
    assert.equal(w.tabs.refreshPreview("t9"), false);
    await w.tabs.open("t2", "https://example.com/");
    assert.equal(w.tabs.refreshPreview("t2"), false);
    for (let i = 0; i < 100; i += 1) {
      assert.equal(w.tabs.refreshPreview("t1"), true);
      await w.clock.advance(10);
    }
    assert.ok(wc.reloads >= 1 && wc.reloads <= 4, `reloads: ${wc.reloads}`);
  });

  it("watches the folder of a live open only, reloads on a change and stops at the tab's close (HL8)", async () => {
    const plain = await opened();
    assert.equal(plain.files.watched.length, 0);
    const { w, wc, files } = await opened({ live: true });
    assert.equal(files.watched.length, 1);
    assert.deepEqual([files.watched[0].folder, files.watched[0].options.recursive], [folder, true]);
    files.watched[0].onChange("change", "index.html");
    await w.clock.advance(200);
    assert.equal(wc.reloads, 1);
    w.tabs.close("t1");
    assert.equal(files.watched[0].watcher.closed, true);
  });

  it("stops every watcher when the main window closes (HL8)", async () => {
    const { w, files } = await opened({ live: true });
    w.win.emit("closed");
    assert.equal(files.watched[0].watcher.closed, true);
  });

  it("builds the page menu with the file items on the preview tab and without them on a web page (HL11, HL12)", async () => {
    const { w, wc, menu } = await opened();
    wc.emit("context-menu", {}, { linkURL: "file:///etc/passwd" });
    for (let i = 0; i < 100 && menu.built.length === 0; i += 1) await new Promise((resolve) => setTimeout(resolve, 5));
    assert.deepEqual(menu.built[0].map((item) => item.label).filter(Boolean), ["Copy Link Address", "Back", "Forward", "Reload", "Show Source", "Reveal in Explorer", "Inspect"]);
    await w.tabs.open("t2", "https://example.com/");
    w.made[1].webContents.emit("context-menu", {}, {});
    for (let i = 0; i < 100 && menu.built.length === 1; i += 1) await new Promise((resolve) => setTimeout(resolve, 5));
    assert.deepEqual(menu.built[1].map((item) => item.label).filter(Boolean), ["Back", "Forward", "Reload", "Save Page As…", "Print…", "Select All", "Inspect"]);
  });
});

describe("the browser:preview and browser:preview-refresh channels (HL5)", () => {
  const wired = (allowed) => {
    const handles = {};
    const calls = [];
    const tabs = {
      openPreview: async (...args) => { calls.push(["openPreview", ...args]); return { ok: true, url: args[1] }; },
      refreshPreview: (...args) => { calls.push(["refreshPreview", ...args]); return true; },
    };
    registerBrowserIpc({ handle: (name, fn) => { handles[name] = fn; }, on: () => {} }, tabs, () => allowed);
    return { handles, calls };
  };

  it("passes only a boolean live and the tabId, behind the main window's top-frame check", async () => {
    const yes = wired(true);
    await yes.handles["browser:preview"]({}, "t1", "asap-preview://x/", { live: "yes", folder: "/etc" });
    await yes.handles["browser:preview"]({}, "t1", "asap-preview://x/", { live: true });
    assert.equal(await yes.handles["browser:preview-refresh"]({}, "t1"), true);
    assert.deepEqual(yes.calls, [
      ["openPreview", "t1", "asap-preview://x/", { live: false }],
      ["openPreview", "t1", "asap-preview://x/", { live: true }],
      ["refreshPreview", "t1"],
    ]);
    const no = wired(false);
    assert.equal(await no.handles["browser:preview-refresh"]({}, "t1"), false);
    assert.deepEqual(no.calls, []);
  });
});
