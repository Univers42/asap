"use strict";
// The files edition's terminal (groot F14 ruling T1-T5): the shell belongs to one top-level window
// on app://terminal; the app's own window can neither drive it nor open it.
const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { terminalWindowFor, createPtyBroker } = require("../desktop-pty");
const { senderAllowed } = require("../desktop-guards");
const { terminalCsp } = require("../desktop-app-protocol");

const contents = (id, url) => {
  const c = { id, isDestroyed: () => false, send() {}, sent: [], postMessage(...a) { c.sent.push(a); } };
  c.mainFrame = { url };
  return c;
};
const event = (sender, frame = sender.mainFrame) => ({ sender, senderFrame: frame });

describe("the files edition's terminal window", () => {
  it("only FILES gets the window; FULL keeps its panel", () => {
    assert.equal(terminalWindowFor("files"), true);
    for (const e of ["full", "local", undefined]) assert.equal(terminalWindowFor(e), false, e);
  });

  it("T4: pty:create from the app's window is refused; only the terminal window's top frame gets a shell", () => {
    const app = contents(1, "app://osionos/index.html");
    const terminal = contents(2, "app://terminal/index.html");
    let started = 0;
    const broker = createPtyBroker({
      senderAllowed: (e, c) => senderAllowed(e, c, "terminal"),
      mainContents: () => terminal,
      startHost: () => { started++; return { post() {} }; },
      randomId: () => "p1",
      createChannel: () => ({ port1: "host", port2: "page" }),
    });
    assert.equal(broker.create(event(app), 80, 24), null);
    assert.equal(broker.create(event(terminal, { url: "app://terminal/index.html" }), 80, 24), null, "a subframe");
    const strayPage = contents(2, "app://osionos/index.html");
    assert.equal(broker.create(event(strayPage), 80, 24), null, "another contents, even on the app's page");
    assert.equal(started, 0);
    assert.equal(broker.create(event(terminal), 80, 24), "p1");
    assert.deepEqual(terminal.sent, [["pty:port", { id: "p1" }, ["page"]]]);
    assert.deepEqual(app.sent, []);
  });

  it("T5: top-level, nothing may frame the page and it fetches only its own static origin", () => {
    const directive = (policy, name) => policy.split(";").map((s) => s.trim()).find((s) => s.startsWith(name + " "));
    const policy = terminalCsp({ topLevel: true });
    assert.equal(directive(policy, "connect-src"), "connect-src 'self'");
    assert.equal(directive(policy, "frame-ancestors"), "frame-ancestors 'none'");
    assert.equal(directive(policy, "script-src"), "script-src 'self' 'wasm-unsafe-eval'");
  });

  // Caveat: a source check: it reads main.js for the one place the window is opened, so an opener
  // spelled another way (a variable holding .open) would pass it.
  it("T3: only a main-process key opens it; no IPC handler does", () => {
    const root = path.join(__dirname, "..");
    const main = fs.readFileSync(path.join(root, "main.js"), "utf8");
    const openers = main.split("\n").filter((l) => l.includes("terminalWindow.open"));
    assert.equal(openers.length, 1);
    assert.match(openers[0], /globalShortcut\.register\(/);
    assert.doesNotMatch(fs.readFileSync(path.join(root, "desktop-terminal-window.js"), "utf8"), /ipcMain/);
    assert.doesNotMatch(fs.readFileSync(path.join(root, "terminal-preload.js"), "utf8"), /invoke\("(?!pty:create)/);
  });

  it("T1: the app window's preload exposes pty only with --osionos-pty, which FILES never passes", () => {
    const main = fs.readFileSync(path.join(__dirname, "..", "main.js"), "utf8");
    assert.match(main, /\.\.\.\(PTY_ENABLED \? \["--osionos-pty"\] : \[\]\)/);
    assert.match(main, /const PTY_ENABLED = ptyEnabledFor\(EDITION\);/);
  });
});
