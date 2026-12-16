// The terminal view's preload (ADR 0097 T2, ADR 0109 WB14) run against fake electron objects.
const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const source = fs.readFileSync(path.join(__dirname, "..", "terminal-preload.js"), "utf8");

function load(origin, isMainFrame = true) {
  const exposed = {};
  const invoked = [];
  const handlers = {};
  const electron = {
    contextBridge: { exposeInMainWorld: (name, api) => { exposed[name] = api; } },
    ipcRenderer: {
      invoke: (...a) => { invoked.push(a); return Promise.resolve("p1"); },
      send() {},
      on: (channel, fn) => { handlers[channel] = fn; },
    },
  };
  new Function("require", "location", "process", "window", source)(() => electron, { origin }, { isMainFrame }, { postMessage() {} });
  return { exposed, invoked, emit: (channel, ...a) => handlers[channel]({ ports: [] }, ...a) };
}

describe("terminal-preload (WB14)", () => {
  it("exposes nothing on the app's page or in a sub-frame", () => {
    assert.deepEqual(load("app://osionos").exposed, {});
    assert.deepEqual(load("app://terminal", false).exposed, {});
  });
  it("onTheme hands the page the last theme main sent, then each new one", () => {
    const p = load("app://terminal");
    p.emit("terminal:theme", { kind: "light" });
    p.emit("terminal:theme", { kind: "dark" });
    const got = [];
    p.exposed.osionosTerminal.onTheme((t) => got.push(t));
    p.emit("terminal:theme", { kind: "light" });
    assert.deepEqual(got, [{ kind: "dark" }, { kind: "light" }]);
  });
  it("create passes a ticket only when given one", async () => {
    const p = load("app://terminal");
    await p.exposed.osionosTerminal.create(80, 24);
    await p.exposed.osionosTerminal.create(80, 24, "tk");
    assert.deepEqual(p.invoked, [["pty:create", 80, 24], ["pty:create", 80, 24, "tk"]]);
  });
  it("onOpen hears a ticket sent before the page listened, and ignores a malformed one", () => {
    const p = load("app://terminal");
    p.emit("terminal:open", { ticket: "early" });
    p.emit("terminal:open", { ticket: 7 });
    p.emit("terminal:open", null);
    const heard = [];
    p.exposed.osionosTerminal.onOpen((ticket) => heard.push(ticket));
    p.emit("terminal:open", { ticket: "late" });
    assert.deepEqual(heard, ["early", "late"]);
  });
  it("readClipboard asks main for the clipboard and nothing else", async () => {
    const p = load("app://terminal");
    await p.exposed.osionosTerminal.readClipboard("ignored");
    assert.deepEqual(p.invoked, [["terminal:clipboard-read"]]);
  });
  it("popMenu hands main the menu's fields and nothing else", async () => {
    const p = load("app://terminal");
    const fields = { items: [], held: null };
    await p.exposed.osionosTerminal.popMenu(fields, "ignored");
    assert.deepEqual(p.invoked, [["terminal:menu", fields]]);
  });
});
