"use strict";
// The files edition's terminal (ADR 0097, which supersedes ADR 0096): the shell belongs to a view on
// app://terminal laid over the main window's panel. The app's page cannot drive the shell; it can
// only place the view, hide it, or ask for it to be shown.
const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { terminalViewFor, createPtyBroker } = require("../desktop-pty");
const { senderAllowed } = require("../desktop-guards");
const { terminalCsp } = require("../desktop-app-protocol");

const root = path.join(__dirname, "..");
const source = (file) => fs.readFileSync(path.join(root, file), "utf8");
const contents = (id, url) => {
  const c = { id, isDestroyed: () => false, send() {}, sent: [], postMessage(...a) { c.sent.push(a); } };
  c.mainFrame = { url };
  return c;
};
const event = (sender, frame = sender.mainFrame) => ({ sender, senderFrame: frame });

describe("the files edition's terminal: wiring", () => {
  it("TP1: only FILES gets the view; FULL keeps its panel", () => {
    assert.equal(terminalViewFor("files"), true);
    for (const e of ["full", "local", undefined]) assert.equal(terminalViewFor(e), false, e);
    assert.match(source("main.js"), /const TERMINAL_VIEW = terminalViewFor\(EDITION\) && !PROFILE\.origin;/);
  });

  it("TP2: top-level, nothing may frame the page and it fetches only its own static origin", () => {
    const directive = (policy, name) => policy.split(";").map((s) => s.trim()).find((s) => s.startsWith(name + " "));
    const policy = terminalCsp({ topLevel: true });
    assert.equal(directive(policy, "connect-src"), "connect-src 'self'");
    assert.equal(directive(policy, "frame-ancestors"), "frame-ancestors 'none'");
    assert.equal(directive(policy, "script-src"), "script-src 'self' 'wasm-unsafe-eval'");
  });

  it("TP3: pty:create from the app's window is refused; only the view's top frame gets a shell", () => {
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
    assert.match(source("main.js"), /mainContents: TERMINAL_VIEW \? terminalView\.contents :/);
  });

  it("TP3: the app window's preload exposes pty only with --osionos-pty, which FILES never passes", () => {
    const main = source("main.js");
    assert.match(main, /\.\.\.\(PTY_ENABLED \? \["--osionos-pty"\] : \[\]\)/);
    assert.match(main, /const PTY_ENABLED = ptyEnabledFor\(EDITION\);/);
  });

  it("TP4/TO5: only the files edition's page gets placeTerminal, showTerminal and themeTerminal, and no shell API comes with them", () => {
    const mentions = source("preload.js").split(/\r?\n/).filter((l) => /terminal/i.test(l)).map((l) => l.trim()).filter((l) => !l.startsWith("//"));
    assert.deepEqual(mentions, ['...(filesEdition ? { onPagesChanged, placeTerminal: (rect) => ipcRenderer.send("terminal:place", rect), showTerminal: () => ipcRenderer.send("terminal:show"), themeTerminal: (theme) => ipcRenderer.send("terminal:theme", theme) } : {}),']);
  });

  it("TP10: no app shortcut names the terminal", () => {
    const registers = [source("main.js"), source("desktop-server-window.js")].join("\n").split(/\r?\n/).filter((l) => /shortcuts\.set\(/.test(l));
    assert.ok(registers.length > 0);
    for (const l of registers) assert.doesNotMatch(l, /terminal|Shift\+X/i, l);
  });

  it("TP11 (TO7 amended): the window and its opener are gone; three focus paths remain", () => {
    assert.equal(fs.existsSync(path.join(root, "desktop-terminal-window.js")), false);
    const main = source("main.js");
    assert.doesNotMatch(main, /createTerminalWindow|openFromAppHandler|terminalWindow/);
    assert.match(main, /ipcMain\.on\("terminal:place", terminalView\.placeFromApp\);/);
    assert.match(main, /ipcMain\.on\("terminal:show", terminalView\.showFromApp\);/);
    assert.match(main, /terminalView\.attach\(win\);/);
    assert.ok(JSON.parse(source("package.json")).build.files.includes("desktop-terminal-view.js"));
  });
});
