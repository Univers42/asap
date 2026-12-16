"use strict";
// One web-tabs main over fake electron pieces and a manual clock, shared by the browser tests.

const { EventEmitter } = require("node:events");
const { createBrowserTabs } = require("../../desktop-browser");
const { fakeSession, fakeViewClass, fakeWindow } = require("./fake-browser");
const { createFakeClock } = require("./fake-clock");

function world({ proxy, resolveHost = async () => ({ endpoints: [] }), networkInterfaces = () => ({}), app = new EventEmitter(), watch, ui } = {}) {
  const ses = fakeSession(proxy);
  const asked = [];
  const win = fakeWindow();
  const { View, made } = fakeViewClass();
  const clock = createFakeClock(1000);
  const opened = [];
  const tabs = createBrowserTabs({
    mainWindow: () => win,
    session: { fromPartition: (name) => { asked.push(name); return ses; } },
    shell: { openExternal: (url) => opened.push(url) },
    View, now: clock.now, timers: clock, resolveHost, networkInterfaces, app, platform: "linux", watch, ui,
  });
  const states = () => win.webContents.sent.filter((m) => m.channel === "browser:state").map((m) => m.payload);
  return { ses, asked, win, made, clock, opened, tabs, states };
}

module.exports = { world };
