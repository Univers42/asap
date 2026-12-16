"use strict";
// What a page may open and where it may go (ruling apps-os AO69 to AO72).

const test = require("node:test");
const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const { guardEveryContents, createOpenIntents, OPEN_INTENTS, MACHINE_WINDOW } = require("../desktop-navigation-guards");
const { openedByTopFrame } = require("../desktop-guards");

const MACHINE = "http://127.0.0.1:4100/?node=laptop";
let nextId = 1;
const frameOf = (parent = null) => ({ parent, frameTreeNodeId: nextId++ });

/** The app with one main window, as the guards see it: every contents made here is guarded. */
function world({ remoteOrigin = null } = {}) {
  const app = new EventEmitter();
  const ipcMain = new EventEmitter();
  const opened = [];
  const main = contentsOf(null);
  const intents = guardEveryContents({
    app, ipcMain, shell: { openExternal: (url) => { opened.push(url); } }, allowed: (event) => event.top === true, skip: (contents) => contents.lane === true,
    remoteOriginOf: () => remoteOrigin, mainContents: () => main, isSameOrigin: (url, origin) => new URL(url).origin === origin, filesFrame: false,
    isPrivateHost: (host) => host === "127.0.0.1" || host === "192.168.1.20",
  });
  function contentsOf(opener) {
    const contents = new EventEmitter();
    contents.mainFrame = frameOf();
    contents.opener = opener;
    contents.setWindowOpenHandler = (handler) => { contents.open = handler; };
    return contents;
  }
  const made = (opener) => { const contents = contentsOf(opener); app.emit("web-contents-created", {}, contents); return contents; };
  app.emit("web-contents-created", {}, main);
  const name = (url, top = true) => { const event = { top }; ipcMain.emit("win:will-open", event, url); return event.returnValue; };
  return { main, made, opened, name, intents };
}

test("a window opened by the top frame is told from one opened by a frame inside the page, or by nobody", () => {
  const parent = { mainFrame: frameOf() };
  assert.equal(openedByTopFrame({ opener: parent.mainFrame }, parent), true);
  assert.equal(openedByTopFrame({ opener: frameOf(parent.mainFrame) }, parent), false);
  assert.equal(openedByTopFrame({ opener: frameOf() }, parent), false, "another window's top frame");
  assert.equal(openedByTopFrame({ opener: null }, parent), false);
  assert.equal(openedByTopFrame({ opener: parent.mainFrame }, null), false);
  assert.equal(openedByTopFrame({ get opener() { throw new Error("gone"); } }, parent), false);
});

test("a named URL is good once and for a few seconds; the list of them stays bounded", () => {
  let clock = 0;
  const intents = createOpenIntents({ now: () => clock });
  intents.grant(MACHINE);
  assert.equal(intents.take(MACHINE), true);
  assert.equal(intents.take(MACHINE), false, "once");
  intents.grant(MACHINE);
  clock = OPEN_INTENTS.ms;
  assert.equal(intents.take(MACHINE), false, "too late");
  clock = 0;
  for (let i = 0; i <= OPEN_INTENTS.limit; i += 1) intents.grant(`https://example.com/${i}`);
  assert.equal(intents.take("https://example.com/0"), false, "the oldest gave its place");
  assert.equal(intents.take(`https://example.com/${OPEN_INTENTS.limit}`), true);
});

test("this machine's page opens as a window only for the URL the top frame named, never for a form's POST", () => {
  const { main, name } = world();
  assert.deepEqual(main.open({ url: MACHINE }), { action: "deny" }, "nobody named it: a framed page asked");
  assert.equal(name(MACHINE, false), false, "a framed page cannot name one");
  assert.deepEqual(main.open({ url: MACHINE }), { action: "deny" });
  assert.equal(name(MACHINE), true);
  assert.deepEqual(main.open({ url: `${MACHINE}&folder=%2Fetc` }), { action: "deny" }, "another URL than the one named");
  assert.deepEqual(main.open({ url: MACHINE }), { action: "allow", overrideBrowserWindowOptions: MACHINE_WINDOW });
  assert.deepEqual(main.open({ url: MACHINE }), { action: "deny" }, "once");
  assert.equal(name(MACHINE), true);
  assert.deepEqual(main.open({ url: MACHINE, postBody: { data: [] } }), { action: "deny" });
  for (const odd of [undefined, 7, "x".repeat(OPEN_INTENTS.urlLength + 1), "file:///etc/passwd", "javascript:alert(1)"]) assert.equal(name(odd), false, String(odd).slice(0, 20));
});

test("an outside link goes to the system browser; a private address only when the top frame named it", () => {
  const { main, opened, name } = world();
  assert.deepEqual(main.open({ url: "http://127.0.0.1:8080/admin" }), { action: "deny" });
  assert.deepEqual(main.open({ url: "http://192.168.1.20/" }), { action: "deny" });
  assert.deepEqual(main.open({ url: MACHINE }), { action: "deny" });
  assert.deepEqual(opened, [], "no private address reached the system browser unnamed");
  name("http://192.168.1.20/");
  main.open({ url: "http://192.168.1.20/" });
  assert.deepEqual(opened, ["http://192.168.1.20/"]);
  const other = world();
  other.main.open({ url: "https://example.com/docs" });
  assert.deepEqual(other.opened, ["https://example.com/docs"], "a public link needs no naming");
  other.main.open({ url: "https://example.com/again", postBody: { data: [] } });
  assert.equal(other.opened.length, 1);
});

test("a window is this machine's only when the top frame opened it: it may then move within, and send its links outside", () => {
  const { main, made, opened } = world();
  const navigate = (contents, url, initiator) => { let refused = false; contents.emit("will-navigate", { initiator, preventDefault: () => { refused = true; } }, url); return refused; };
  const machine = made(main.mainFrame);
  assert.equal(navigate(machine, `${MACHINE}&folder=%2Fhome`, machine.mainFrame), false);
  machine.open({ url: "http://127.0.0.1:3000/" });
  assert.deepEqual(opened, ["http://127.0.0.1:3000/"], "the owner's IDE opens its own previews");
  const fromFrame = made(frameOf(main.mainFrame));
  assert.equal(navigate(fromFrame, MACHINE, fromFrame.mainFrame), true, "a window a framed page opened is no machine window");
  fromFrame.open({ url: "http://127.0.0.1:3001/" });
  assert.equal(opened.length, 1, "and nothing it asks reaches a private address through the browser");
});

test("the main frame never leaves the app; a private address leaves for the browser only when the top frame itself went there", () => {
  const { main, opened } = world();
  const go = (url, initiator) => { let refused = false; main.emit("will-navigate", { initiator, preventDefault: () => { refused = true; } }, url); return refused; };
  assert.equal(go("app://osionos/index.html", main.mainFrame), false);
  assert.equal(go("http://192.168.1.20/", frameOf(main.mainFrame)), true);
  assert.equal(go("http://192.168.1.20/", null), true);
  assert.deepEqual(opened, []);
  assert.equal(go("http://192.168.1.20/", main.mainFrame), true);
  assert.equal(go("https://example.com/", frameOf(main.mainFrame)), true);
  assert.deepEqual(opened, ["http://192.168.1.20/", "https://example.com/"]);
});

test("a lane with guards of its own is left alone, and the server's window opens no machine page", () => {
  const app = new EventEmitter();
  guardEveryContents({ app, ipcMain: new EventEmitter(), shell: {}, allowed: () => false, skip: (contents) => contents.lane === true, remoteOriginOf: () => null, mainContents: () => null, isSameOrigin: () => false, filesFrame: false, isPrivateHost: () => true });
  const lane = Object.assign(new EventEmitter(), { lane: true, setWindowOpenHandler() { throw new Error("guarded twice"); } });
  assert.doesNotThrow(() => app.emit("web-contents-created", {}, lane));
  assert.equal(lane.listenerCount("will-navigate"), 0);
  const server = world({ remoteOrigin: "https://osionos.example" });
  assert.equal(server.name(MACHINE), true);
  assert.deepEqual(server.main.open({ url: MACHINE }), { action: "deny" });
  assert.deepEqual(server.opened, [MACHINE], "named by the server's own top frame, it is a link like another");
});
