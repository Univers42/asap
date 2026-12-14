"use strict";
// The browsing history's channels (ADR 0114 LS14, LS15): every one answers only the app's top
// frame, a visit reaches the main window as one append event, and quitting flushes the file.

const { describe, it, afterEach } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { EventEmitter } = require("node:events");
const { startBrowsingHistory } = require("../desktop-browsing-history-ipc");
const { fakeWindow } = require("./support/fake-browser");
const { createFakeClock } = require("./support/fake-clock");

const dirs = [];
afterEach(() => { for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true }); });

function started(allowed = () => true) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "history-ipc-"));
  dirs.push(dir);
  const handles = {};
  const ipcMain = { handle: (name, fn) => { handles[name] = fn; } };
  const win = fakeWindow();
  const app = new EventEmitter();
  const clock = createFakeClock(1_000_000);
  const recorder = startBrowsingHistory({ ipcMain, allowed, mainWindow: () => win, app, historyDir: dir, profile: "local", now: clock.now, timers: clock });
  return { recorder, handles, win, app, dir };
}

const sentVisits = (win) => win.webContents.sent.filter((m) => m.channel === "history:visit").map((m) => m.payload);

describe("startBrowsingHistory", () => {
  it("registers four channels and answers nothing to another sender (C12)", async () => {
    const s = started(() => false);
    assert.deepEqual(Object.keys(s.handles).sort(), ["history:clear", "history:forget", "history:snapshot", "history:user"]);
    assert.equal(await s.handles["history:user"]({}, "u1"), false);
    s.recorder.visit("https://example.com/");
    assert.deepEqual(await s.handles["history:snapshot"]({}), []);
    assert.deepEqual(sentVisits(s.win), []);
  });

  it("records nothing before the app names its user", async () => {
    const s = started();
    s.recorder.visit("https://example.com/");
    assert.deepEqual(await s.handles["history:snapshot"]({}), []);
    assert.deepEqual(sentVisits(s.win), []);
  });

  it("sends each visit and each retitle to the main window, and the snapshot holds them", async () => {
    const s = started();
    assert.equal(await s.handles["history:user"]({}, "u1"), true);
    s.recorder.visit("https://example.com/a?q=1");
    s.recorder.retitle("https://example.com/a", "A page");
    const sent = sentVisits(s.win);
    assert.deepEqual(sent.map((v) => [v.url, v.title]), [["https://example.com/a", ""], ["https://example.com/a", "A page"]]);
    assert.deepEqual((await s.handles["history:snapshot"]({})).map((v) => v.title), ["A page"]);
  });

  it("refuses a user id that is not a plain id", async () => {
    const s = started();
    assert.equal(await s.handles["history:user"]({}, "../etc"), false);
    assert.equal(await s.handles["history:user"]({}, 42), false);
  });

  it("clears and forgets on the files the store owns (LS15)", async () => {
    const s = started();
    await s.handles["history:user"]({}, "u1");
    s.recorder.visit("https://example.com/");
    s.app.emit("before-quit");
    const file = path.join(s.dir, "local-u1.json");
    await s.recorder.flush();
    assert.ok(fs.existsSync(file), "quitting flushes the pending write");
    await s.handles["history:clear"]({});
    assert.equal(fs.existsSync(file), false);
    assert.deepEqual(await s.handles["history:snapshot"]({}), []);
    fs.writeFileSync(path.join(s.dir, "local-u2.json"), "{}");
    await s.handles["history:forget"]({}, "u2");
    assert.equal(fs.existsSync(path.join(s.dir, "local-u2.json")), false);
  });

  it("sends nothing to a closed main window", async () => {
    const s = started();
    await s.handles["history:user"]({}, "u1");
    s.win.destroyed = true;
    s.recorder.visit("https://example.com/");
    assert.deepEqual(sentVisits(s.win), []);
  });
});
