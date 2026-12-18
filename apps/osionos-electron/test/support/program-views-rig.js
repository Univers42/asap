"use strict";
// The program panes' main side with X and the panes replaced by recorders, shared by the suites
// that drive desktop-program-views.js.

const { EventEmitter } = require("node:events");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { createProgramViews } = require("../../desktop-program-views");

const parseDisplay = (d) => (/^:\d+$/.test(d ?? "") ? { number: d.slice(1) } : null);

const session = { DISPLAY: ":0", XDG_SESSION_TYPE: "x11" };
const enabled = { ...session, ASAP_PROGRAM_PANES: "1" };
const xError = "/tmp/.X11-unix/X0 cookie 0x400004";

function tempDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "program-views-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function fakeWindow() {
  const win = new EventEmitter();
  win.webContents = Object.assign(new EventEmitter(), { sent: [], send: (channel, value) => win.webContents.sent.push([channel, value]), getZoomFactor: () => 1 });
  win.getNativeWindowHandle = () => { const b = Buffer.alloc(8); b.writeUInt32LE(0x400004, 0); return b; };
  win.getContentBounds = () => ({ x: 0, y: 0, width: 1000, height: 700 });
  win.getBounds = () => ({ x: 0, y: 0, width: 1000, height: 700 });
  win.isDestroyed = () => false;
  return win;
}

function rig({ env = enabled, configFile, optInFile, confirmOptIn, platform = "linux", ozone = "x11", wm = "KWin", failOnce = false, openFails = false, release,
  held = ["t1"] } = {}) {
  const calls = [];
  const loads = [];
  const win = fakeWindow();
  const x11Events = [];
  const wire = {
    parseDisplay,
    connectX11: async (options) => {
      calls.push(["connect", options.display]);
      if (failOnce && calls.length === 1) throw new Error(xError);
      return { onEvent: (fn) => x11Events.push(fn), close: () => calls.push(["x11-close"]) };
    },
  };
  async function open(tabId, appId) {
    calls.push(["open", tabId, appId]);
    if (openFails) throw new Error(xError);
    return { ok: true };
  }
  const made = {};
  const panesModule = {
    readWindowManager: async () => wm,
    createProgramPanes: (options) => {
      made.options = options;
      calls.push(["panes", options.host, options.ownPid === process.pid]);
      options.onState("t1", "held");
      return {
        open,
        place: async (tabId, bounds) => calls.push(["place", tabId, bounds]),
        close: async (tabId) => { calls.push(["close", tabId]); return { closing: true }; },
        releaseAll: async () => { calls.push(["releaseAll"]); return release; },
        held: () => held,
        cover: async () => calls.push(["cover"]),
        uncover: async () => calls.push(["uncover"]),
      };
    },
  };
  const modules = async () => { loads.push("x11"); return { wire, panesModule }; };
  const options = { window: () => win, systemApps: {}, scaleOf: () => 1, modules, platform, ozone, env, configFile, optInFile, confirmOptIn };
  return { views: createProgramViews(options), calls, loads, win, options, made, drop: () => x11Events.at(-1)({ type: "closed" }) };
}

module.exports = { parseDisplay, session, enabled, xError, tempDir, rig };
