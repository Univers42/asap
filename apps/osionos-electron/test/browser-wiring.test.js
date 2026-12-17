// The web tab's wiring in main.js and preload.js. main.js cannot load without electron, so its
// half is pinned on the source; the preload runs in a vm with fake electron pieces.
const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { appSchemePrivileges } = require("../desktop-guards");

const root = path.join(__dirname, "..");
const source = (file) => fs.readFileSync(path.join(root, file), "utf8");

function runPreload({ argv, origin }) {
  const exposed = {};
  const calls = [];
  const listeners = new Map();
  const ipcRenderer = {
    invoke: (...args) => { calls.push(["invoke", ...args]); return Promise.resolve({ ok: true }); },
    send: (...args) => calls.push(["send", ...args]),
    on: (channel, fn) => listeners.set(channel, [...(listeners.get(channel) || []), fn]),
    removeListener: (channel, fn) => listeners.set(channel, (listeners.get(channel) || []).filter((f) => f !== fn)),
  };
  const electron = { contextBridge: { exposeInMainWorld: (name, api) => { exposed[name] = api; } }, ipcRenderer };
  const sandbox = { require: (id) => (id === "electron" ? electron : require(id)), process: { argv }, location: { origin }, window: { postMessage() {} } };
  vm.runInNewContext(source("preload.js"), sandbox);
  const emit = (channel, payload) => { for (const fn of listeners.get(channel) || []) fn({}, payload); };
  return { api: exposed.osionosDesktop, calls, emit, listeners };
}

describe("web tab wiring", () => {
  it("BD6/SB1: the gate is the hardened, local, sandboxed window, and only then is the page told", () => {
    const main = source("main.js");
    assert.match(main, /const webTab = startWebTab\(\{ edition: EDITION, remote: Boolean\(PROFILE\.origin\), noSandbox: app\.commandLine\.hasSwitch\("no-sandbox"\),/);
    assert.match(main, /\.\.\.\(webTab \? \["--osionos-web-tab"\] : \[\]\)/);
    assert.equal((main.match(/createBrowserTabs|registerBrowserIpc|webTabFor/g) || []).length, 0);
  });

  it("LP6/LP8: main registers asap-preview standard and secure only, and hands the files ops the web tab's mint, reserve and machine-save hook (#242)", () => {
    const main = source("main.js");
    assert.match(main, /\{ scheme: "asap-preview", privileges: \{ standard: true, secure: true \} \}/);
    assert.equal((main.match(/asap-preview/g) || []).length, 1);
    assert.match(main, /hostActionsFor\(\{[^\n]*, preview: webTab && webTab\.mintPreview, previewBuffer: webTab && webTab\.reservePreview, previewSource: webTab && webTab\.mintPreviewSource, previewSaved: webTab && webTab\.machineSaved \}\)/);
  });

  // HL1: a regex over the line passes `corsEnabled: false` and misses a key added on another line;
  // evaluating the registered array pins the privileges object itself.
  it("HL1: asap-preview's privileges are exactly { standard, secure }, so the page reads no CORS-mode load", () => {
    const list = source("main.js").match(/registerSchemesAsPrivileged\((\[[\s\S]*?\])\);/);
    assert.ok(list, "main.js registers its schemes in one call");
    // The app scheme's privileges come from the guards, by edition; the array is evaluated with them.
    const schemes = vm.runInNewContext(`(${list[1]})`, { appSchemePrivileges, EDITION: "files" });
    const preview = schemes.filter((entry) => entry.scheme === "asap-preview");
    assert.equal(preview.length, 1);
    assert.deepEqual({ ...preview[0].privileges }, { standard: true, secure: true });
  });

  it("FR2 (asap #245): asap-font is exactly { standard, secure, corsEnabled }, the preview's only CORS scheme", () => {
    const list = source("main.js").match(/registerSchemesAsPrivileged\((\[[\s\S]*?\])\);/);
    const schemesOf = (EDITION) => vm.runInNewContext(`(${list[1]})`, { appSchemePrivileges, EDITION });
    const fonts = schemesOf("files").filter((entry) => entry.scheme === "asap-font");
    assert.equal(fonts.length, 1);
    assert.deepEqual({ ...fonts[0].privileges }, { standard: true, secure: true, corsEnabled: true });
    const corsOf = (edition) => [...schemesOf(edition).filter((entry) => entry.privileges.corsEnabled).map((entry) => entry.scheme)];
    // The files edition's app scheme claims no CORS, so the font scheme is the only one there.
    assert.deepEqual(corsOf("files"), ["asap-font"]);
    assert.deepEqual(corsOf("full"), ["app", "asap-font"]);
  });

  it("C12: main answers the browser channels only behind the app's top frame check", () => {
    assert.match(source("main.js"), /startWebTab\(\{[^\n]*, ipcMain, allowed: appTopFrame, mainWindow: \(\) => mainWindow,/);
    assert.match(source("main.js"), /const appTopFrame = \(event\) => senderAllowed\(event, mainWindow && mainWindow\.webContents\);/);
  });

  it("BD1/BD2: the app's own navigation guards leave the web tab's views to their own", () => {
    assert.match(source("main.js"), /guardEveryContents\(\{[^}]*skip: \(contents\) => Boolean\(webTab\) && webTab\.ownsContents\(contents\),/);
    const guards = source("desktop-navigation-guards.js");
    assert.match(guards, /app\.on\("web-contents-created", \(_event, contents\) => \{\s+if \(!skip\(contents\)\) guardContents\(/);
  });

  it("BD13: the views follow the main window's reloads, crashes and close without main attaching them", () => {
    assert.doesNotMatch(source("main.js"), /webTab\.attach/);
    assert.match(source("desktop-browser.js"), /if \(w !== attachedTo\) attach\(w\);/);
  });

  it("SB13: the reload shortcut targets the main window, never a focused web view", () => {
    const main = source("main.js");
    const line = main.split(/\r?\n/).findIndex((l) => l.includes('shortcuts.set("CommandOrControl+Shift+R"'));
    const body = main.split(/\r?\n/).slice(line, line + 3).join("\n");
    assert.doesNotMatch(body, /getFocusedWindow/);
    assert.match(body, /mainWindow && !mainWindow\.isDestroyed\(\)/);
  });

  it("main.js stays within the 300-line file limit", () => {
    assert.ok(source("main.js").split(/\r?\n/).length <= 301);
  });

  it("BD6: the preload has no browser member without the flag, or on another origin", () => {
    assert.equal(runPreload({ argv: [], origin: "app://osionos" }).api.browser, undefined);
    assert.equal(runPreload({ argv: ["--osionos-web-tab"], origin: "http://127.0.0.1:4000" }).api.browser, undefined);
  });

  it("contract: open, search and openPreview invoke, place/act/close send, on the browser channels", async () => {
    const { api, calls } = runPreload({ argv: ["--osionos-web-tab"], origin: "app://osionos" });
    assert.deepEqual(Object.keys(api.browser).sort(), ["act", "close", "onChord", "onMenuOpen", "onPreviewFile", "onState", "open", "openLink", "openPreview", "place", "refreshPreview", "search"]);
    await api.browser.open("t1", "example.com");
    await api.browser.search("t1", "https://s.example/?q={query}", "x");
    await api.browser.openPreview("t1", "asap-preview://pabc/x.html");
    await api.browser.openPreview("t1", "asap-preview://pabc/x.html", { live: true });
    await api.browser.refreshPreview("t1");
    api.browser.place("t1", { x: 1, y: 2, width: 300, height: 200 });
    api.browser.act("t1", "back");
    api.browser.close("t1");
    assert.deepEqual(JSON.parse(JSON.stringify(calls)), [
      ["invoke", "browser:open", "t1", "example.com"],
      ["invoke", "browser:search", "t1", "https://s.example/?q={query}", "x"],
      ["invoke", "browser:preview", "t1", "asap-preview://pabc/x.html", { live: false }],
      ["invoke", "browser:preview", "t1", "asap-preview://pabc/x.html", { live: true }],
      ["invoke", "browser:preview-refresh", "t1"],
      ["send", "browser:place", "t1", { x: 1, y: 2, width: 300, height: 200 }],
      ["send", "browser:act", "t1", "back"],
      ["send", "browser:close", "t1"],
    ]);
  });

  it("contract: onState, onChord and onPreviewFile relay main's messages and return the unsubscribe", () => {
    const { api, emit, listeners } = runPreload({ argv: ["--osionos-web-tab"], origin: "app://osionos" });
    const states = [];
    const chords = [];
    const stopState = api.browser.onState((s) => states.push(s));
    const stopChord = api.browser.onChord((c) => chords.push(c));
    const files = [];
    const stopFile = api.browser.onPreviewFile((f) => files.push(f));
    emit("browser:state", { tabId: "t1", live: true });
    emit("browser:chord", { tabId: "t1", chord: "address" });
    emit("browser:preview-file", { tabId: "t1", rel: "a.html", action: "source" });
    stopState();
    stopChord();
    stopFile();
    emit("browser:preview-file", { tabId: "t1", rel: "b.html", action: "reveal" });
    assert.deepEqual(files, [{ tabId: "t1", rel: "a.html", action: "source" }]);
    emit("browser:state", { tabId: "t1", live: false });
    assert.deepEqual(states, [{ tabId: "t1", live: true }]);
    assert.deepEqual(chords, [{ tabId: "t1", chord: "address" }]);
    assert.equal(listeners.get("browser:state").length, 0);
    assert.equal(listeners.get("browser:chord").length, 0);
  });
});

describe("browsing history wiring (ADR 0114 LS14)", () => {
  it("main passes one folder in userData and the profile's name", () => {
    assert.match(source("main.js"), /startWebTab\(\{[^\n]*historyDir: path\.join\(app\.getPath\("userData"\), "browsing-history"\), profile: PROFILE\.name \}\);/);
  });

  it("the preload has no history without the web tab, or on another origin", () => {
    assert.equal(runPreload({ argv: [], origin: "app://osionos" }).api.browsingHistory, undefined);
    assert.equal(runPreload({ argv: ["--osionos-web-tab"], origin: "http://127.0.0.1:4000" }).api.browsingHistory, undefined);
  });

  it("snapshot, clear, user and forget invoke; onVisit relays and unsubscribes", async () => {
    const { api, calls, emit, listeners } = runPreload({ argv: ["--osionos-web-tab"], origin: "app://osionos" });
    assert.deepEqual(Object.keys(api.browsingHistory).sort(), ["clear", "forget", "onVisit", "snapshot", "user"]);
    await api.browsingHistory.snapshot();
    await api.browsingHistory.user("u1");
    await api.browsingHistory.forget("u2");
    await api.browsingHistory.clear();
    assert.deepEqual(JSON.parse(JSON.stringify(calls)), [
      ["invoke", "history:snapshot"], ["invoke", "history:user", "u1"], ["invoke", "history:forget", "u2"], ["invoke", "history:clear"],
    ]);
    const visits = [];
    const stop = api.browsingHistory.onVisit((v) => visits.push(v));
    emit("history:visit", { url: "https://example.com/", title: "", frecency: 1 });
    stop();
    emit("history:visit", { url: "https://other.example/", title: "", frecency: 2 });
    assert.deepEqual(visits.map((v) => v.url), ["https://example.com/"]);
    assert.equal(listeners.get("history:visit").length, 0);
  });
});

describe("web suggestion wiring (ADR 0114 LS17, LS18)", () => {
  it("the preload has no suggestions without the web tab (a remote profile), or on another origin", () => {
    assert.equal(runPreload({ argv: [], origin: "app://osionos" }).api.webSuggest, undefined);
    assert.equal(runPreload({ argv: ["--osionos-web-tab"], origin: "http://127.0.0.1:4000" }).api.webSuggest, undefined);
  });

  it("query sends an engine id, the text and a query id, never a URL; cancel sends", async () => {
    const { api, calls } = runPreload({ argv: ["--osionos-web-tab"], origin: "app://osionos" });
    assert.deepEqual(Object.keys(api.webSuggest).sort(), ["cancel", "query"]);
    await api.webSuggest.query("duckduckgo", "rust bor", 3);
    api.webSuggest.cancel();
    assert.deepEqual(JSON.parse(JSON.stringify(calls)), [
      ["invoke", "suggest:query", { engineId: "duckduckgo", text: "rust bor", queryId: 3 }], ["send", "suggest:cancel"],
    ]);
  });
});
