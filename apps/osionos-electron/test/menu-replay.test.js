"use strict";
// asap #241: a right press that only closed a native menu (GTK) is replayed where it landed, and only then.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const { replayClosingRightPress, windowContents } = require("../desktop-menu-replay");

function contents() {
  const wc = new EventEmitter();
  wc.sent = [];
  wc.destroyed = false;
  wc.isDestroyed = () => wc.destroyed;
  wc.sendInputEvent = (event) => wc.sent.push(event);
  wc.input = (type, x = 600, y = 400, button = "right") => wc.emit("input-event", {}, { type, button, x, y });
  return wc;
}

function armed(wcs) {
  const menu = new EventEmitter();
  const timers = [];
  replayClosingRightPress(menu, () => wcs, { setTimer: (fn) => timers.push(fn) });
  menu.emit("menu-will-show");
  return { menu, expire: () => timers.forEach((fn) => fn()) };
}

const PRESS_AT = (x, y) => [
  { type: "mouseDown", button: "right", x, y, clickCount: 1 },
  { type: "mouseUp", button: "right", x, y, clickCount: 1 },
];

test("GTK order: the menu closes, then a lone right release arrives; the press is replayed there, once", () => {
  const wc = contents();
  const { menu } = armed([wc]);
  menu.emit("menu-will-close");
  wc.input("mouseUp", 600, 400);
  assert.deepEqual(wc.sent, PRESS_AT(600, 400));
  wc.input("mouseUp", 600, 400);
  assert.equal(wc.sent.length, 2, "the replay's own release does not replay again");
  assert.equal(wc.listenerCount("input-event"), 0);
});

test("a press the platform passed on (macOS) is not replayed", () => {
  const wc = contents();
  const { menu } = armed([wc]);
  wc.input("mouseDown");
  menu.emit("menu-will-close");
  wc.input("mouseUp");
  assert.deepEqual(wc.sent, []);
});

test("a release before the close, Escape, or a left release replays nothing", () => {
  const wc = contents();
  const { menu } = armed([wc]);
  wc.input("mouseUp");
  menu.emit("menu-will-close");
  wc.input("mouseUp", 10, 10, "left");
  assert.deepEqual(wc.sent, []);
});

test("the replay goes to the view the release landed in, and the watch ends after its window", () => {
  const page = contents();
  const view = contents();
  const { menu, expire } = armed([page, view]);
  menu.emit("menu-will-close");
  view.input("mouseUp", 30, 40);
  assert.deepEqual(view.sent, PRESS_AT(30, 40));
  assert.deepEqual(page.sent, []);
  const late = armed([page]);
  late.menu.emit("menu-will-close");
  late.expire();
  expire();
  assert.equal(page.listenerCount("input-event"), 0);
});

test("windowContents lists the window's page and its live views only", () => {
  const page = contents();
  const live = contents();
  const gone = contents();
  gone.destroyed = true;
  const win = { isDestroyed: () => false, webContents: page, contentView: { children: [{ webContents: live }, { webContents: gone }, {}] } };
  assert.deepEqual(windowContents(win), [page, live]);
  assert.deepEqual(windowContents(null), []);
});
