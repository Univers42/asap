"use strict";
// The devil's conditions on the page menu (2026-12-17, WM2 WM4 WM5 WM7 WM8): what a page-supplied URL may reach.
const test = require("node:test");
const assert = require("node:assert/strict");
const vm = require("node:vm");
const { createPageActions, mediaScript, safeFileName } = require("../desktop-page-actions.js");
const { createOneShotGrants } = require("../desktop-one-shot.js");

const isOwnNetwork = (host) => typeof host === "string" && /^(?:192\.168\.|10\.)|\.local$|^localhost$/u.test(host);

function actionsAt(topUrl, { frameUrl, isWebLane = true, throttle } = {}) {
  const opened = [];
  const sent = [];
  const actions = createPageActions({
    ui: { clipboard: { writeText: () => {} } }, shell: { openExternal: (u) => opened.push(u) }, toPage: (c, p) => sent.push([c, p]),
    reload: () => {}, win: () => null, isOwnNetwork, saves: createOneShotGrants(), links: createOneShotGrants(), ...(throttle ? { throttle } : {}),
  });
  const wc = { getURL: () => topUrl, isDestroyed: () => false, navigationHistory: { canGoBack: () => false, canGoForward: () => false } };
  const params = frameUrl === undefined ? {} : { frame: frameUrl === null ? { isDestroyed: () => true } : { isDestroyed: () => false, url: frameUrl } };
  const tab = { id: "t1" };
  return { can: actions.checks(tab, wc, params, isWebLane), act: actions.performer(tab, wc, params, isWebLane), opened, sent };
}

test("WM2: a public frame inside an admitted LAN page reaches no LAN link; the LAN page itself does", () => {
  const lanTop = "http://192.168.1.1/admin";
  assert.equal(actionsAt(lanTop, { frameUrl: "https://ads.example/" }).can.open("http://192.168.1.1/reboot"), false);
  assert.equal(actionsAt(lanTop, { frameUrl: lanTop }).can.open("http://192.168.1.1/reboot"), true);
  assert.equal(actionsAt(lanTop, { frameUrl: null }).can.open("http://192.168.1.1/reboot"), false, "a destroyed frame counts as public");
  assert.equal(actionsAt("https://example.com/").can.open("http://printer.local/"), false);
  assert.equal(actionsAt("https://example.com/").can.open("https://other.example/"), true);
});

test("a right-click inside a subframe names that frame; the top frame and a destroyed one name none", () => {
  assert.equal(actionsAt("https://example.com/", { frameUrl: "https://frame.example/" }).can.frameUrl, "https://frame.example/");
  assert.equal(actionsAt("https://example.com/", { frameUrl: null }).can.frameUrl, null);
  assert.equal(actionsAt("https://example.com/").can.frameUrl, null);
});

test("WM4: only http(s) opens or saves; every other scheme is copy-only", () => {
  const { can } = actionsAt("https://example.com/");
  for (const url of ["javascript:alert(1)", "data:text/html,x", "file:///etc/passwd", "blob:https://example.com/1", "chrome-extension://abc/x", "asap-preview://paaaa/x", "asap-font://x"]) {
    assert.equal(can.open(url), false, url);
    assert.equal(can.save(url), false, url);
    assert.equal(can.external(url), false, url);
  }
});

test("LP15: a preview token is never opened in a new tab or saved, even from its own preview", () => {
  const { can } = actionsAt("asap-preview://paaaaaaaaaaaaaaaaaaaaaaaaaa/page.html");
  assert.equal(can.open("asap-preview://paaaaaaaaaaaaaaaaaaaaaaaaaa/other.html"), false);
  assert.equal(can.save("asap-preview://paaaaaaaaaaaaaaaaaaaaaaaaaa/pic.png"), false);
});

test("WM5: the system browser gets public http(s) only, and no more than one link per throttle window", () => {
  let clock = 0;
  const { createExternalOpenThrottle } = require("../desktop-guards.js");
  const world = actionsAt("http://192.168.1.1/", { frameUrl: "http://192.168.1.1/", throttle: createExternalOpenThrottle({ now: () => clock }) });
  assert.equal(world.can.external("http://192.168.1.1/x"), false);
  assert.equal(world.can.external("http://nas.local/"), false);
  world.act("open-external", "http://192.168.1.1/x");
  world.act("open-external", "https://a.example/");
  world.act("open-external", "https://b.example/");
  clock = 5000;
  world.act("open-external", "https://c.example/");
  assert.deepEqual(world.opened, ["https://a.example/", "https://c.example/"]);
});

test("WM1: a refused link is never offered to the app page", () => {
  const world = actionsAt("https://example.com/", { frameUrl: "https://example.com/" });
  world.act("open-tab", "http://192.168.1.1/");
  world.act("open-tab", "file:///etc/passwd");
  assert.deepEqual(world.sent, []);
});

test("WM7: a save's default name is a bare file name, never a path the page wrote", () => {
  assert.equal(safeFileName("../../.bashrc", "x"), "bashrc");
  assert.equal(safeFileName("a\\..\\..\\evil.exe", "x"), "evil.exe");
  assert.equal(safeFileName("", "page"), "page");
  assert.equal(safeFileName("Report: Q4", "page"), "Report: Q4");
});

test("WM8: a hostile srcURL stays a string literal in the media script", () => {
  const hostile = `"); globalThis.pwned = true; ("`;
  const script = mediaScript("play", hostile, { x: "1); globalThis.pwned = true; (", y: 2 });
  const played = [];
  const media = { currentSrc: hostile, play: () => { played.push(true); return Promise.resolve(); } };
  const sandbox = { document: { querySelectorAll: () => [media], elementFromPoint: () => null } };
  vm.runInNewContext(script, sandbox);
  assert.equal(sandbox.pwned, undefined);
  assert.deepEqual(played, [true]);
  assert.equal(mediaScript("rm -rf", "x"), null, "an unknown command makes no script");
  assert.equal(mediaScript("rate-9", "x"), null, "only the six fixed speeds");
  const rated = { currentSrc: "v", playbackRate: 1 };
  vm.runInNewContext(mediaScript("rate-1.5", "v"), { document: { querySelectorAll: () => [rated] } });
  assert.equal(rated.playbackRate, 1.5);
});
