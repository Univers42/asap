"use strict";
// An app's partition name, main's one call that starts the app views, and the channel the app's
// page opens one by (desktop-app-views.js, ruling apps-os AO31, AO35, AO37, AO39).

const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { registerAppViewsIpc, startAppViews, appPartition, partitionDir } = require("../desktop-app-views");
const { appWorld, endpoint, idOf, OWNER, SCOPE, CLASS_OF, classesOf } = require("./support/app-views-world");

const RECT = { x: 10, y: 40, width: 800, height: 600 };
const APP = "http://192.168.1.5:3000";
const HOSTS = { "192.168.1.5": ["192.168.1.5"], "192.168.1.6": ["192.168.1.6"], "example.com": ["93.184.216.34"] };
const row = (n, url = `${APP}/`, network = "lan") => ({ _id: idOf(n), endpoints: [endpoint(url, network)] });
const nameOf = (n) => `persist:app:u-${OWNER}:${idOf(n)}`;
const settle = async () => { for (let i = 0; i < 10; i += 1) await new Promise(setImmediate); };

describe("an app's partition name (AO31)", () => {
  it("is built from a scope and an id that are UUIDs", () => {
    assert.equal(appPartition(SCOPE, idOf(1)), nameOf(1));
    assert.equal(appPartition(`workspace:${OWNER}`, idOf(1)), `persist:app:w-${OWNER}:${idOf(1)}`);
  });

  it("refuses anything else before a session could be made of it", () => {
    for (const id of ["../x", "a:b", "/", "x".repeat(65), "", "ABCDEF00-0000-4000-8000-000000000001", `${idOf(1)}/..`, null, undefined, 7]) {
      assert.throws(() => appPartition(SCOPE, id), TypeError, String(id));
    }
    for (const scope of ["", "user", `user:${OWNER}:x`, `admin:${OWNER}`, "user:../..", `constructor:${OWNER}`, null]) {
      assert.throws(() => appPartition(scope, idOf(1)), TypeError, String(scope));
    }
  });

  it("names the folder Chromium keeps it in", () => {
    assert.equal(partitionDir("/data", nameOf(1)), path.join("/data", "Partitions", `app%3Au-${OWNER}%3A${idOf(1)}`));
  });
});

describe("startAppViews", () => {
  it("sweeps at start, opens by id, and forgets an app the moment its row is removed", async () => {
    const userData = fs.mkdtempSync(path.join(os.tmpdir(), "app-views-start-"));
    try {
      const stale = path.join(userData, "Partitions", `app%3Au-${OWNER}%3A${idOf(7)}`);
      fs.mkdirSync(stale, { recursive: true });
      const w = appWorld({ hosts: { ...HOSTS, "crm.test": ["10.0.0.7"] } });
      const rows = [{ _id: idOf(1), endpoints: [endpoint("http://crm.test/", "named")] }];
      const listeners = [];
      const handlers = {};
      const views = await startAppViews({
        tabs: w.tabs, session: { fromPartition: (name) => w.sessions.get(name) ?? w.sessions.set(name, w.sessionFor()).get(name) }, scope: SCOPE, userData,
        ipcMain: { handle: (channel, listener) => { handlers[channel] = listener; } }, allowed: () => true, window: () => w.win,
        apps: { rows: () => rows, endpointsOf: (found) => found.endpoints, classOf: CLASS_OF, classesOf, ownPorts: () => [], onWritten: (listener) => listeners.push(listener) },
      });
      assert.equal(fs.existsSync(stale), false, "the folder of an app that is gone");
      assert.deepEqual(await handlers["apps:open"]({}, "t1", idOf(1)), { ok: true, url: "http://crm.test/" });
      const ses = w.sessions.get(nameOf(1));
      const cancelled = (url) => new Promise((resolve) => { ses.handlers.beforeRequest({ url, resourceType: "mainFrame", webContents: w.made[0].webContents }, (answer) => resolve(answer.cancel)); });
      assert.equal(await cancelled("http://crm.test/"), false, "with no health service the name is pinned for this run");
      w.hosts["crm.test"] = ["93.184.216.34"];
      assert.equal(await cancelled("http://crm.test/"), true);
      listeners[0]({ row: rows[0], change: "edited" });
      assert.equal(w.made[0].webContents.closed, false);
      listeners[0]({ row: rows[0], change: "removed" });
      await settle();
      assert.equal(w.made[0].webContents.closed, true);
      assert.equal(ses.cleared.length, 1);
      assert.equal(typeof views.open, "function");
    } finally {
      fs.rmSync(userData, { recursive: true, force: true });
    }
  });

  it("sweeps the program partitions the opens-as store no longer names, and none when it cannot be read (OR15)", async () => {
    const kept = "33333333-3333-4333-8333-333333333333";
    const old = "44444444-4444-4444-8444-444444444444";
    const folder = (uuid) => `app%3Ap-${OWNER}%3A${uuid}`;
    const startWith = async (partitions) => {
      const userData = fs.mkdtempSync(path.join(os.tmpdir(), "app-views-start-"));
      for (const uuid of [kept, old]) fs.mkdirSync(path.join(userData, "Partitions", folder(uuid)), { recursive: true });
      const w = appWorld({ hosts: HOSTS });
      await startAppViews({
        tabs: w.tabs, session: { fromPartition: () => w.sessionFor() }, scope: SCOPE, userData, ipcMain: { handle: () => {} }, allowed: () => true, window: () => w.win,
        apps: { rows: () => [], endpointsOf: () => [], classOf: CLASS_OF, classesOf, ownPorts: () => [], onWritten: () => {} },
        programs: { find: () => null, partitions },
      });
      const left = fs.readdirSync(path.join(userData, "Partitions")).sort();
      fs.rmSync(userData, { recursive: true, force: true });
      return left;
    };
    assert.deepEqual(await startWith(async () => [kept]), [folder(kept)]);
    const logged = console.error;
    console.error = () => {};
    try {
      assert.deepEqual(await startWith(() => { throw new Error("opens_as_read_failed"); }), [folder(kept), folder(old)]);
    } finally {
      console.error = logged;
    }
  });
});

describe("the apps:open channel (AO35)", () => {
  it("answers only the app's top frame, and takes an id, never an address", async () => {
    const w = appWorld({ rows: [row(1)], hosts: HOSTS });
    let handler;
    let allow = false;
    registerAppViewsIpc({ handle: (channel, listener) => { assert.equal(channel, "apps:open"); handler = listener; } }, w.views, () => allow);
    assert.deepEqual(await handler({}, "t1", idOf(1)), { ok: false, reason: "off" });
    assert.equal(w.made.length, 0);
    allow = true;
    assert.deepEqual(await handler({}, "t1", "http://192.168.1.1/"), { ok: false, reason: "off" });
    assert.deepEqual(await handler({}, "t1", idOf(1)), { ok: true, url: `${APP}/` });
  });

  it("moves the keyboard at three known places in the view host and nowhere else (AO36)", () => {
    const root = path.join(__dirname, "..");
    const sites = fs.readdirSync(root).filter((file) => /^desktop-(browser|app-).*\.js$/u.test(file)).sort().flatMap((file) =>
      fs.readFileSync(path.join(root, file), "utf8").split("\n").map((line) => line.trim()).filter((line) => line.includes(".focus(") && !line.startsWith("//")).map((line) => `${file}: ${line}`));
    assert.deepEqual(sites, [
      // A hidden view that took the keyboard gives it back to the app's page.
      "desktop-browser-view.js: if (main && !main.isDestroyed()) main.focus();",
      // A view hidden while it held the keyboard gives it back.
      "desktop-browser.js: if (w && tab.view.webContents.isFocused()) w.webContents.focus();",
      // The owner's own focus action, on a shown view in a focused window.
      'desktop-browser.js: else if (action === "focus" && tab.shown && win() && win().isFocused()) wc.focus();',
    ]);
  });

  it("is offered by the preload only where apps are kept, and its source holds no window call (AO37)", () => {
    const preload = fs.readFileSync(path.join(__dirname, "..", "preload.js"), "utf8");
    assert.match(preload, /\.\.\.\(filesEdition \? \{ openApp: \(tabId, appId\) => ipcRenderer\.invoke\("apps:open", tabId, appId\)/u);
    for (const file of ["desktop-app-views.js", "desktop-app-network.js"]) {
      const source = fs.readFileSync(path.join(__dirname, "..", file), "utf8");
      assert.doesNotMatch(source, /\.(focus|show|moveTop|flashFrame|bounce|setAlwaysOnTop)\(/u, file);
      assert.equal(source.includes("loadURL("), false, file);
    }
  });
});
