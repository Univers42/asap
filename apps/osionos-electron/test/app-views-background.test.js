"use strict";
// An app's view that nobody is looking at (desktop-app-views.js, ruling apps-os AO12, AO28, AO30):
// what happens when it was never shown, when its picture does not come, and when two doors open
// one tab at the same time. Found by the security review of 2026-12-16.

const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const { CAPTURE_MS } = require("../desktop-app-views");
const { PARTITION } = require("../desktop-browser-partition");
const { appWorld, endpoint, idOf } = require("./support/app-views-world");

const RECT = { x: 10, y: 40, width: 800, height: 600 };
const APP = "http://192.168.1.5:3000";
const HOSTS = { "192.168.1.5": ["192.168.1.5"], "192.168.1.6": ["192.168.1.6"], "example.com": ["93.184.216.34"] };
const row = (n, url = `${APP}/`) => ({ _id: idOf(n), endpoints: [endpoint(url, "lan")] });
const settle = async () => { for (let i = 0; i < 10; i += 1) await new Promise(setImmediate); };
const FROZEN = ["capture", "Page.setWebLifecycleState:frozen"];

describe("an app's view nobody is looking at", () => {
  it("is held once its page has loaded, though it was never shown (AO12)", async () => {
    const w = appWorld({ rows: [row(1)], hosts: HOSTS });
    await w.views.open("t1", idOf(1));
    const wc = w.made[0].webContents;
    wc.emit("did-start-loading");
    await settle();
    assert.deepEqual(wc.lifecycle, [], "it loads first");
    wc.emit("did-stop-loading");
    await settle();
    assert.deepEqual(wc.lifecycle, FROZEN);
    assert.equal(w.sent("browser:state").at(-1).paused, true);
    assert.equal(w.sent("browser:snapshot").length, 1, "its page gets a picture for the placeholder");
    wc.emit("did-stop-loading");
    await settle();
    assert.deepEqual(wc.lifecycle, FROZEN, "a held page is not held twice");
    w.tabs.place("t1", RECT);
    await settle();
    assert.deepEqual(wc.lifecycle.slice(2), ["Page.setWebLifecycleState:active"]);
    wc.emit("did-stop-loading");
    await settle();
    assert.equal(wc.lifecycle.length, 3, "a page on screen that finishes loading stays awake");
  });

  it("leaves a web tab that was never shown running", async () => {
    const w = appWorld({ hosts: HOSTS });
    await w.tabs.open("t1", "example.com");
    w.made[0].webContents.emit("did-stop-loading");
    await settle();
    assert.deepEqual(w.made[0].webContents.lifecycle, []);
  });

  it("wakes a held page before it is asked to load again, then holds it again", async () => {
    const w = appWorld({ rows: [row(1)], hosts: HOSTS });
    await w.views.open("t1", idOf(1));
    const wc = w.made[0].webContents;
    wc.emit("did-stop-loading");
    await settle();
    const order = [];
    const loadURL = wc.loadURL.bind(wc);
    wc.loadURL = (url) => { order.push([...wc.lifecycle.slice(2), "load"]); return loadURL(url); };
    assert.deepEqual(await w.views.open("t1", idOf(1)), { ok: true, url: `${APP}/` });
    assert.deepEqual(order, [["Page.setWebLifecycleState:active", "load"]], "a frozen page is never handed a load");
    assert.equal(w.made.length, 1);
    wc.emit("did-stop-loading");
    await settle();
    assert.deepEqual(wc.lifecycle.slice(3), FROZEN);
  });

  it("gives up a picture that does not come, freezes all the same, and can take the next one (AO30)", async () => {
    let stuck = true;
    const picture = () => (stuck ? new Promise(() => {}) : { isEmpty: () => false, toJPEG: () => Buffer.from("x") });
    const w = appWorld({ rows: [row(1), row(2, "http://192.168.1.6:8080/")], hosts: HOSTS, picture });
    await w.views.open("t1", idOf(1));
    w.tabs.place("t1", RECT);
    w.tabs.place("t1", null);
    await w.clock.advance(CAPTURE_MS - 1);
    assert.deepEqual(w.made[0].webContents.lifecycle, ["capture"]);
    await w.clock.advance(1);
    await settle();
    assert.deepEqual(w.made[0].webContents.lifecycle, FROZEN);
    assert.deepEqual(w.sent("browser:snapshot"), []);
    stuck = false;
    await w.views.open("t2", idOf(2));
    w.tabs.place("t2", RECT);
    w.tabs.place("t2", null);
    await settle();
    assert.deepEqual(w.made[1].webContents.lifecycle, FROZEN, "the stuck capture does not hold the next one back");
    assert.equal(w.sent("browser:snapshot").length, 1);
  });

  it("never loads one door's address into a view the other door made, when both open one tab at once", async () => {
    for (const order of [["app", "web"], ["web", "app"]]) {
      const w = appWorld({ rows: [row(1)], hosts: HOSTS });
      const doors = { app: () => w.views.open("t1", idOf(1)), web: () => w.tabs.open("t1", "example.com") };
      const answers = await Promise.all(order.map((door) => doors[door]()));
      assert.equal(answers.filter((answer) => answer.ok).length, 1, `${order}: one door wins, the other is told off`);
      for (const view of w.made) {
        const web = view.options.webPreferences.session === w.sessions.get(PARTITION);
        const strangers = view.webContents.loads.filter((url) => url.startsWith(APP) === web);
        assert.deepEqual(strangers, [], `${order}: a ${web ? "web" : "app"} view loaded the other door's address`);
      }
      assert.equal(w.made.filter((view) => !view.webContents.closed).length, 1);
    }
  });

  it("keeps an app's visits out of the web tab's history", async () => {
    const visits = [];
    const w = appWorld({ rows: [row(1)], hosts: HOSTS, history: { visit: (url) => visits.push(url), retitle: () => {} } });
    await w.views.open("t1", idOf(1));
    await w.tabs.open("t2", "example.com");
    assert.equal(visits.length, 1);
    assert.match(visits[0], /example\.com/u);
  });
});
