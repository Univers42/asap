"use strict";
// An app's views on the web tab's pool (desktop-app-views.js, ruling apps-os AO24-AO39), against
// fake electron pieces and a manual clock.

const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { MAX_LIVE, IDLE_MS } = require("../desktop-browser");
const { partitionDir, programPartition } = require("../desktop-app-views");
const { PARTITION } = require("../desktop-browser-partition");
const { fakeEvent } = require("./support/fake-browser");
const { appWorld, endpoint, idOf, OWNER } = require("./support/app-views-world");

const RECT = { x: 10, y: 40, width: 800, height: 600 };
const APP = "http://192.168.1.5:3000";
const HOSTS = { "192.168.1.5": ["192.168.1.5"], "192.168.1.6": ["192.168.1.6"], "example.com": ["93.184.216.34"] };
const row = (n, url = `${APP}/`, network = "lan") => ({ _id: idOf(n), endpoints: [endpoint(url, network)] });
const nameOf = (n) => `persist:app:u-${OWNER}:${idOf(n)}`;
const settle = async () => { for (let i = 0; i < 10; i += 1) await new Promise(setImmediate); };

describe("createAppViews", () => {
  it("makes no view, no session and no request before the first open (AO24)", async () => {
    const w = appWorld({ rows: [row(1)], hosts: HOSTS });
    assert.equal(w.made.length, 0);
    assert.equal(w.sessions.size, 0);
    for (const [tabId, appId] of [["", idOf(1)], ["t1", "nope"], ["t1", `${idOf(1)}x`], ["t1", null], ["a b", idOf(1)]]) {
      assert.deepEqual(await w.views.open(tabId, appId), { ok: false, reason: "off" }, `${tabId} ${appId}`);
    }
    assert.deepEqual(await w.views.open("t1", idOf(9)), { ok: false, reason: "gone" });
    assert.equal(w.made.length, 0);
    assert.equal(w.sessions.size, 0);
  });

  it("opens the app's recorded address in its own partition, hidden, with the web tab's options (AO26, AO27)", async () => {
    const w = appWorld({ rows: [row(1)], hosts: HOSTS });
    assert.deepEqual(await w.views.open("t1", idOf(1)), { ok: true, url: `${APP}/` });
    assert.deepEqual([...w.sessions.keys()], [nameOf(1)]);
    const [view] = w.made;
    const prefs = view.options.webPreferences;
    assert.equal(prefs.session, w.sessions.get(nameOf(1)));
    assert.deepEqual({ ...prefs, session: null }, { session: null, sandbox: true, contextIsolation: true, nodeIntegration: false, spellcheck: false, webviewTag: false, safeDialogs: true });
    assert.equal("preload" in prefs, false);
    assert.equal(view.visible, false);
    assert.deepEqual(w.win.children, [view]);
    assert.deepEqual(view.webContents.loads, [`${APP}/`]);
  });

  it("gives every app a session of its own, hardened like the web tab's and with no preview scheme (AO32)", async () => {
    const w = appWorld({ rows: [row(1), row(2, "http://192.168.1.6:8080/")], hosts: HOSTS });
    await w.views.open("t1", idOf(1));
    await w.views.open("t2", idOf(2));
    await w.tabs.open("t3", "example.com");
    assert.deepEqual([...w.sessions.keys()].sort(), [nameOf(1), nameOf(2), PARTITION].sort());
    const ses = w.sessions.get(nameOf(1));
    assert.deepEqual(Object.keys(ses.schemes), []);
    assert.deepEqual(Object.keys(w.sessions.get(PARTITION).schemes).sort(), ["asap-font", "asap-preview"], "the web tab keeps its preview schemes");
    const answers = [];
    ses.handlers.request({}, "geolocation", (granted) => answers.push(granted));
    assert.deepEqual([answers, ses.handlers.check(), ses.handlers.device(), ses.spell], [[false], false, false, false]);
  });

  it("counts an app's view as the pool's own: it gets no client certificate (AO32)", async () => {
    const w = appWorld({ rows: [row(1)], hosts: HOSTS });
    await w.views.open("t1", idOf(1));
    assert.equal(w.tabs.ownsContents(w.made[0].webContents), true);
    const event = fakeEvent();
    const picked = [];
    w.app.emit("select-client-certificate", event, w.made[0].webContents, `${APP}/`, [{ subjectName: "owner" }], (cert) => picked.push(cert));
    assert.deepEqual([event.prevented, picked], [true, [undefined]]);
    assert.equal(w.app.listenerCount("select-client-certificate"), 1);
  });

  it("applies the web tab's guards to an app's view, with the app's own rule for a move (AO33, AO34)", async () => {
    const w = appWorld({ rows: [row(1)], hosts: HOSTS });
    await w.views.open("t1", idOf(1));
    const wc = w.made[0].webContents;
    assert.equal(wc.webrtcPolicy, "disable_non_proxied_udp");
    assert.deepEqual(wc.openHandler({ url: "http://192.168.1.1/", referrer: { url: `${APP}/` } }), { action: "deny" });
    const moved = (url, from = `${APP}/`) => { const event = fakeEvent({ url, isMainFrame: true, initiator: { url: from } }); wc.emit("will-navigate", event, url); return !event.prevented; };
    assert.equal(moved("http://192.168.1.1/admin"), false, "the router, from the app's own page");
    assert.equal(moved("https://idp.example/login"), true);
    assert.equal(moved(`${APP}/callback`, "https://idp.example/login"), true, "back from a sign-in page");
    const webview = fakeEvent();
    wc.emit("will-attach-webview", webview);
    const trusted = [];
    wc.emit("certificate-error", fakeEvent(), `${APP}/`, "net::ERR_CERT_AUTHORITY_INVALID", {}, (trust) => trusted.push(trust));
    assert.deepEqual([webview.prevented, trusted], [true, [false]]);
  });

  it("filters the app's session by the app's rule: its own address answers, the router beside it does not", async () => {
    const w = appWorld({ rows: [row(1)], hosts: { ...HOSTS, "192.168.1.1": ["192.168.1.1"] } });
    await w.views.open("t1", idOf(1));
    const ses = w.sessions.get(nameOf(1));
    const cancelled = (details) => new Promise((resolve) => { ses.handlers.beforeRequest(details, (answer) => resolve(answer.cancel)); });
    const own = { url: `${APP}/`, top: { url: `${APP}/` } };
    assert.equal(await cancelled({ url: `${APP}/api`, resourceType: "xhr", frame: own }), false);
    assert.equal(await cancelled({ url: "http://192.168.1.1/", resourceType: "xhr", frame: own }), true);
    assert.equal(await cancelled({ url: "http://192.168.1.1/", resourceType: "mainFrame", webContents: w.made[0].webContents }), true);
    assert.equal(w.sent("browser:state").at(-1).problem.detail, "private-address");
    assert.equal(await cancelled({ url: "asap-preview://token/index.html", resourceType: "mainFrame", webContents: w.made[0].webContents }), true, "no preview answers here");
  });

  it("keeps one pool of live views across web tabs and apps (AO29)", async () => {
    assert.equal(MAX_LIVE, 3);
    const w = appWorld({ rows: [row(1), row(2, "http://192.168.1.6:8080/")], hosts: HOSTS });
    await w.tabs.open("web1", "example.com");
    w.tabs.place("web1", RECT);
    await w.clock.advance(10);
    await w.views.open("app1", idOf(1));
    w.tabs.place("app1", RECT);
    await w.clock.advance(10);
    await w.tabs.open("web2", "example.com");
    await w.views.open("app2", idOf(2));
    assert.equal(w.made.length, 4);
    assert.deepEqual(w.made.map((view) => view.webContents.closed), [true, false, false, false], "the least recently shown goes, whoever opened it");
  });

  it("freezes the page as its view hides, says so, and wakes it as it shows again (AO12, AO28)", async () => {
    const w = appWorld({ rows: [row(1)], hosts: HOSTS });
    await w.views.open("t1", idOf(1));
    const wc = w.made[0].webContents;
    assert.deepEqual(wc.lifecycle, [], "a view that was never shown loads in the background");
    w.tabs.place("t1", RECT);
    w.tabs.place("t1", null);
    await settle();
    assert.deepEqual(wc.lifecycle, ["capture", "Page.setWebLifecycleState:frozen"], "the picture first: a capture wakes a frozen page");
    assert.equal(w.sent("browser:state").at(-1).paused, true);
    w.tabs.place("t1", null);
    await settle();
    assert.equal(wc.lifecycle.length, 2, "a second hide of a hidden view freezes nothing again");
    w.tabs.place("t1", RECT);
    await settle();
    assert.deepEqual(wc.lifecycle.slice(2), ["Page.setWebLifecycleState:active"]);
    assert.equal("paused" in w.sent("browser:state").at(-1), false);
  });

  it("leaves a web tab's page running when it hides", async () => {
    const w = appWorld({ hosts: HOSTS });
    await w.tabs.open("t1", "example.com");
    w.tabs.place("t1", RECT);
    w.tabs.place("t1", null);
    await settle();
    assert.deepEqual(w.made[0].webContents.lifecycle, []);
    assert.deepEqual(w.sent("browser:snapshot"), []);
  });

  it("sends the page a picture of the hidden app, one capture at a time (AO30)", async () => {
    const pending = [];
    const picture = () => new Promise((resolve) => { pending.push(() => resolve({ isEmpty: () => false, toJPEG: (quality) => Buffer.from(`jpeg@${quality}`) })); });
    const w = appWorld({ rows: [row(1), row(2, "http://192.168.1.6:8080/")], hosts: HOSTS, picture });
    await w.views.open("t1", idOf(1));
    await w.views.open("t2", idOf(2));
    for (const tabId of ["t1", "t2"]) { w.tabs.place(tabId, RECT); w.tabs.place(tabId, null); }
    await settle();
    assert.deepEqual(w.made.map((view) => view.webContents.captures), [1, 0], "the second hide does not start a second capture");
    assert.deepEqual(w.made.map((view) => view.webContents.lifecycle), [["capture"], ["Page.setWebLifecycleState:frozen"]], "and freezes at once, while the first waits for its picture");
    pending.shift()();
    await settle();
    assert.deepEqual(w.sent("browser:snapshot"), [{ tabId: "t1", jpeg: Buffer.from("jpeg@70") }]);
    assert.deepEqual(w.made[0].webContents.lifecycle, ["capture", "Page.setWebLifecycleState:frozen"]);
  });

  it("sends no picture of a view that is back on screen, and none that is empty", async () => {
    const pending = [];
    let empty = false;
    const picture = () => new Promise((resolve) => { pending.push(() => resolve({ isEmpty: () => empty, toJPEG: () => Buffer.from("x") })); });
    const w = appWorld({ rows: [row(1)], hosts: HOSTS, picture });
    await w.views.open("t1", idOf(1));
    w.tabs.place("t1", RECT);
    w.tabs.place("t1", null);
    await settle();
    w.tabs.place("t1", RECT);
    pending.shift()();
    await settle();
    assert.equal(w.made[0].webContents.lifecycle.includes("Page.setWebLifecycleState:frozen"), false, "nor is a view that is back on screen frozen");
    empty = true;
    w.tabs.place("t1", null);
    await settle();
    pending.shift()();
    await settle();
    assert.deepEqual(w.sent("browser:snapshot"), []);
  });

  it("closes a view whose page cannot be frozen: a hidden page is never left running (AO12)", async () => {
    const w = appWorld({ rows: [row(1)], hosts: HOSTS, freezeFails: () => true });
    await w.views.open("t1", idOf(1));
    w.tabs.place("t1", RECT);
    w.tabs.place("t1", null);
    await settle();
    assert.equal(w.made[0].webContents.closed, true);
    assert.equal(w.sent("browser:state").at(-1).live, false);
  });

  it("discards a hidden app at five minutes, frozen from the first second (AO28)", async () => {
    const w = appWorld({ rows: [row(1)], hosts: HOSTS });
    await w.views.open("t1", idOf(1));
    w.tabs.place("t1", RECT);
    w.tabs.place("t1", null);
    await w.clock.advance(59_000);
    assert.equal(w.sent("browser:state").at(-1).paused, true);
    await w.clock.advance(IDLE_MS - 59_000 - 1);
    assert.equal(w.made[0].webContents.closed, false);
    await w.clock.advance(1);
    assert.equal(w.made[0].webContents.closed, true);
    const last = w.sent("browser:state").at(-1);
    assert.deepEqual([last.live, "paused" in last, last.url], [false, false, `${APP}/`], "the address stays for the placeholder");
    await w.views.open("t1", idOf(1));
    assert.equal(w.made.length, 2);
    assert.equal("paused" in w.sent("browser:state").at(-1), false, "a fresh view is not a paused one");
  });

  it("starts from a fresh view and the new rule when the app's address moved", async () => {
    const w = appWorld({ rows: [row(1)], hosts: HOSTS });
    await w.views.open("t1", idOf(1));
    w.table[0] = row(1, "http://192.168.1.6:8080/");
    assert.deepEqual(await w.views.open("t1", idOf(1)), { ok: true, url: "http://192.168.1.6:8080/" });
    assert.deepEqual(w.made.map((view) => view.webContents.closed), [true, false]);
    assert.equal(w.sessions.size, 1, "the same partition: the app keeps what it stored");
    const ses = w.sessions.get(nameOf(1));
    const cancelled = (url) => new Promise((resolve) => { ses.handlers.beforeRequest({ url, resourceType: "mainFrame", webContents: w.made[1].webContents }, (answer) => resolve(answer.cancel)); });
    assert.deepEqual([await cancelled(`${APP}/`), await cancelled("http://192.168.1.6:8080/")], [true, false], "the old address is a stranger now");
    assert.equal(Object.keys(ses.events).length, 1, "the session is hardened once, not once per rule");
  });

  it("starts from a fresh view when a tab changes hands between the web tab and an app", async () => {
    const w = appWorld({ rows: [row(1)], hosts: HOSTS });
    await w.tabs.open("t1", "example.com");
    await w.views.open("t1", idOf(1));
    assert.deepEqual(w.made.map((view) => view.webContents.closed), [true, false], "a page never crosses into another session's rules");
    assert.equal(w.made[1].options.webPreferences.session, w.sessions.get(nameOf(1)));
    await w.tabs.open("t1", "example.com");
    assert.deepEqual(w.made.map((view) => view.webContents.closed), [true, true, false]);
    assert.equal(w.made[2].options.webPreferences.session, w.sessions.get(PARTITION));
  });

  it("forgets a removed app: its views close, its storage and cache are cleared, its folder is deleted (AO39)", async () => {
    const removed = [];
    const w = appWorld({ rows: [row(1), row(2, "http://192.168.1.6:8080/")], hosts: HOSTS, userData: "/data", files: { rm: async (dir, options) => { removed.push([dir, options]); } } });
    await w.views.open("t1", idOf(1));
    await w.views.open("t2", idOf(2));
    await w.views.forget(idOf(1));
    assert.deepEqual(w.made.map((view) => view.webContents.closed), [true, false]);
    const ses = w.sessions.get(nameOf(1));
    assert.deepEqual([ses.cleared.length, ses.cache], [1, 1]);
    assert.deepEqual(ses.wiped, ["clearStorageData", "clearCache", "clearCodeCaches", "clearAuthCache", "clearHostResolverCache", "closeAllConnections"], "the six clears of OR11 before the folder goes");
    assert.deepEqual(removed, [[partitionDir("/data", nameOf(1)), { recursive: true, force: true }]]);
    await w.views.forget(idOf(3));
    assert.equal(removed.length, 2, "an app never opened in this run still loses its folder");
    assert.equal(w.sessions.size, 2, "and no session is made to do it");
    await assert.rejects(w.views.forget("../../etc"), TypeError);
  });

  it("at start drops the folders of this owner's apps that are gone, and nothing else", async () => {
    const userData = fs.mkdtempSync(path.join(os.tmpdir(), "app-views-"));
    try {
      const partitions = path.join(userData, "Partitions");
      const other = "22222222-2222-4222-8222-222222222222";
      const names = [`app%3Au-${OWNER}%3A${idOf(1)}`, `app%3Au-${OWNER}%3A${idOf(2)}`, `app%3Au-${other}%3A${idOf(2)}`, `app%3Aw-${OWNER}%3A${idOf(2)}`, "osionos-browser", `app%3Au-${OWNER}%3Anot-an-id`];
      for (const name of names) fs.mkdirSync(path.join(partitions, name, "Local Storage"), { recursive: true });
      const w = appWorld({ userData });
      assert.equal(await w.views.sweep([idOf(1)]), 1);
      assert.deepEqual(fs.readdirSync(partitions).sort(), names.filter((name) => name !== names[1]).sort());
      assert.equal(w.sessions.size, 0);
      assert.equal(await appWorld({ userData: path.join(userData, "missing") }).views.sweep([]), 0);
    } finally {
      fs.rmSync(userData, { recursive: true, force: true });
    }
  });
});

// A program the owner chose to open at a web address (ruling apps-one-runtime OR7, OR11): its
// address comes from main's own store (native/opensAs.mjs), never from a workspace row.
describe("a program that opens as a web address", () => {
  const PROGRAM = "program-0123456789ab";
  const HOME = "https://example.com";
  const PART = "33333333-3333-4333-8333-333333333333";
  const OTHER_PART = "44444444-4444-4444-8444-444444444444";
  const choice = (partition = PART, origin = HOME) => ({ programId: "d0123456789abcdef", origin, partition });
  const programName = (partition = PART) => `persist:app:p-${OWNER}:${partition}`;
  const TAB = `app-${PROGRAM}`;
  const world = (options = {}) => appWorld({ hosts: HOSTS, programs: new Map([[PROGRAM, choice()]]), ...options });

  it("refuses a program its owner chose no address for: no view, no session", async () => {
    const w = world();
    assert.deepEqual(await w.views.open("app-program-0123456789ac", "program-0123456789ac"), { ok: false, reason: "unknown_app" });
    for (const appId of ["program-0123456789AB", "program-0123", `${PROGRAM}0`, "program-../../etc"]) {
      assert.deepEqual(await w.views.open(TAB, appId), { ok: false, reason: "off" }, appId);
    }
    assert.deepEqual([w.made.length, w.sessions.size], [0, 0]);
  });

  it("opens the chosen address in a partition of its own and tells the page its home", async () => {
    const w = world();
    assert.deepEqual(await w.views.open(TAB, PROGRAM), { ok: true, url: `${HOME}/` });
    assert.deepEqual([...w.sessions.keys()], [programName()]);
    assert.equal(programPartition(`user:${OWNER}`, PART), programName());
    assert.deepEqual(w.made[0].webContents.loads, [`${HOME}/`]);
    const state = w.sent("browser:state").filter((one) => one.tabId === TAB).at(-1);
    assert.equal(state.homeOrigin, HOME);
    await w.tabs.open("web1", "example.com");
    assert.equal("homeOrigin" in w.sent("browser:state").filter((one) => one.tabId === "web1").at(-1), false, "a web tab has no home");
    assert.equal(w.pins.size, 0, "a program's address is never pinned in the apps' health store");
  });

  it("never reads a workspace row: another member's row cannot change where it opens (OR11)", async () => {
    const w = world({ rows: [{ _id: PROGRAM, endpoints: [endpoint(`${APP}/`, "lan")] }] });
    assert.deepEqual(await w.views.open(TAB, PROGRAM), { ok: true, url: `${HOME}/` });
    w.programs.delete(PROGRAM);
    assert.deepEqual(await w.views.open(TAB, PROGRAM), { ok: false, reason: "unknown_app" }, "the owner's choice alone opens it");
  });

  it("moves off its home to a public https page and back; a private address stays refused (OR7)", async () => {
    const w = world();
    await w.views.open(TAB, PROGRAM);
    const wc = w.made[0].webContents;
    const moved = (url, from = `${HOME}/`) => { const event = fakeEvent({ url, isMainFrame: true, initiator: { url: from } }); wc.emit("will-navigate", event, url); return !event.prevented; };
    assert.equal(moved("https://idp.example/login"), true);
    assert.equal(moved("http://192.168.1.1/admin"), false);
    const commit = (url) => { wc.url = url; wc.emit("did-navigate", {}, url, 200); };
    const last = () => w.sent("browser:state").filter((one) => one.tabId === TAB).at(-1);
    commit("https://idp.example/login");
    assert.deepEqual([new URL(last().url).origin, last().homeOrigin], ["https://idp.example", HOME], "off home, the page shows where it is");
    commit(`${HOME}/client`);
    assert.equal(new URL(last().url).origin, last().homeOrigin, "home again, the page shows the program's name");
    const ses = w.sessions.get(programName());
    const cancelled = (url) => new Promise((resolve) => { ses.handlers.beforeRequest({ url, resourceType: "mainFrame", webContents: wc }, (answer) => resolve(answer.cancel)); });
    assert.deepEqual([await cancelled(`${HOME}/client`), await cancelled("http://192.168.1.1/")], [false, true]);
  });

  it("refuses its home once the name answers from the owner's own network", async () => {
    const w = world({ hosts: { ...HOSTS, "example.com": ["192.168.1.5"] } });
    await w.views.open(TAB, PROGRAM);
    const ses = w.sessions.get(programName());
    const cancelled = await new Promise((resolve) => { ses.handlers.beforeRequest({ url: `${HOME}/`, resourceType: "mainFrame", webContents: w.made[0].webContents }, (answer) => resolve(answer.cancel)); });
    assert.equal(cancelled, true);
  });

  // OR11 (amends AO31): a new partition per address would leave one more session that cannot be torn down.
  it("keeps one partition across 20 address changes and empties it in place each time (OR11)", async () => {
    const removed = [];
    const hosts = { ...HOSTS };
    for (let change = 1; change <= 20; change += 1) hosts[`app${change}.example.com`] = ["93.184.216.34"];
    const w = world({ hosts, userData: "/data", files: { rm: async (dir) => { removed.push(dir); } } });
    await w.views.open(TAB, PROGRAM);
    const ses = w.sessions.get(programName());
    for (let change = 1; change <= 20; change += 1) {
      for (const kind of ["cookie", "localStorage", "indexedDB", "cache"]) ses.stored.add(kind);
      const origin = `https://app${change}.example.com`;
      w.programs.set(PROGRAM, choice(PART, origin));
      const shown = w.made.at(-1);
      await w.views.clearProgram(PROGRAM, PART);
      assert.equal(shown.webContents.closed, true, `change ${change}: the page at the old address is closed`);
      assert.deepEqual([...ses.stored], [], `change ${change}: nothing the old address stored crosses`);
      assert.deepEqual(await w.views.open(TAB, PROGRAM), { ok: true, url: `${origin}/` });
      assert.equal(w.made.at(-1).options.webPreferences.session, ses);
    }
    assert.deepEqual([...w.sessions.keys()], [programName()], "one session, however often the address moves");
    assert.deepEqual(ses.wiped.slice(0, 6), ["clearStorageData", "clearCache", "clearCodeCaches", "clearAuthCache", "clearHostResolverCache", "closeAllConnections"]);
    assert.equal(ses.wiped.length, 20 * 6);
    assert.deepEqual(removed, [], "the kept partition keeps its folder");
    assert.equal(w.made.filter((view) => !view.webContents.closed).length, 1);
  });

  it("removes the folder of a kept partition no session holds in this run, and makes no session to do it (OR11)", async () => {
    const removed = [];
    const w = world({ userData: "/data", files: { rm: async (dir, options) => { removed.push([dir, options]); } } });
    await w.views.clearProgram(PROGRAM, PART);
    assert.deepEqual(removed, [[partitionDir("/data", programName()), { recursive: true, force: true }]]);
    assert.deepEqual([w.sessions.size, w.made.length], [0, 0]);
    await assert.rejects(w.views.clearProgram("../../etc", PART), TypeError);
    await assert.rejects(w.views.clearProgram(PROGRAM, "../../etc"), TypeError);
    assert.equal(removed.length, 1);
  });

  it("rejects when the partition cannot be emptied, and the page at the old address stays closed", async () => {
    const w = world();
    await w.views.open(TAB, PROGRAM);
    const ses = w.sessions.get(programName());
    ses.clearAuthCache = async () => { throw new Error("network service gone"); };
    await assert.rejects(w.views.clearProgram(PROGRAM, PART), /network service gone/);
    assert.equal(w.made[0].webContents.closed, true);
  });

  it("forgets a program: its view closes, its storage is cleared, its folder is deleted (AO39, OR15)", async () => {
    const removed = [];
    const w = world({ userData: "/data", files: { rm: async (dir, options) => { removed.push([dir, options]); } } });
    await w.views.open(TAB, PROGRAM);
    await w.views.forgetProgram(PROGRAM, PART);
    assert.equal(w.made[0].webContents.closed, true);
    const ses = w.sessions.get(programName());
    assert.deepEqual(ses.wiped, ["clearStorageData", "clearCache", "clearCodeCaches", "clearAuthCache", "clearHostResolverCache", "closeAllConnections"], "the six clears before the folder goes");
    assert.deepEqual(removed, [[partitionDir("/data", programName()), { recursive: true, force: true }]]);
    await assert.rejects(w.views.forgetProgram("../../etc", PART), TypeError);
    await assert.rejects(w.views.forgetProgram(PROGRAM, "../../etc"), TypeError);
    assert.equal(removed.length, 1);
  });

  it("keeps every program's folder through the start sweep of the owner's apps", async () => {
    const userData = fs.mkdtempSync(path.join(os.tmpdir(), "app-views-"));
    try {
      const folder = path.join(userData, "Partitions", `app%3Ap-${OWNER}%3A${PART}`);
      fs.mkdirSync(folder, { recursive: true });
      assert.equal(await appWorld({ userData }).views.sweep([]), 0);
      assert.equal(fs.existsSync(folder), true);
    } finally {
      fs.rmSync(userData, { recursive: true, force: true });
    }
  });

  // A partition whose clearing failed while the app ran (Chromium holding it, a full disk) has no
  // address naming it any more; the next start is where it goes (AO39, OR15).
  it("at start drops the folder of every program partition the opens-as store no longer names", async () => {
    const userData = fs.mkdtempSync(path.join(os.tmpdir(), "app-views-"));
    try {
      const partitions = path.join(userData, "Partitions");
      const other = "22222222-2222-4222-8222-222222222222";
      const names = [`app%3Ap-${OWNER}%3A${PART}`, `app%3Ap-${OWNER}%3A${OTHER_PART}`, `app%3Ap-${other}%3A${OTHER_PART}`, `app%3Au-${OWNER}%3A${idOf(1)}`, `app%3Ap-${OWNER}%3Anot-a-uuid`];
      for (const name of names) fs.mkdirSync(path.join(partitions, name, "Local Storage"), { recursive: true });
      const w = appWorld({ userData });
      assert.equal(await w.views.sweep([idOf(1)], [PART]), 1);
      assert.deepEqual(fs.readdirSync(partitions).sort(), names.filter((name) => name !== names[1]).sort());
      assert.equal(w.sessions.size, 0);
    } finally {
      fs.rmSync(userData, { recursive: true, force: true });
    }
  });
});
