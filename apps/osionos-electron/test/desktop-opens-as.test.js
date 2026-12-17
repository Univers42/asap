"use strict";
// Where a program opens, as main sets it (desktop-opens-as.js, ruling apps-one-runtime OR11, OR12,
// OR15, OR17, AO31, AO39): nothing loads before the owner asks, the address is typed in main's own
// box only, and a cleared or replaced address takes what it stored on this device with it.

const { describe, it, before, after } = require("node:test");
const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const { createOpensAs } = require("../desktop-opens-as");
const { partitionDir, programPartition } = require("../desktop-app-views");
const { assertOwnerOnly } = require("./owner-only");

const NATIVE = path.join(__dirname, "..", "native");
const SLACK = "d0123456789abcdef";
const SCOPE = "user:11111111-1111-4111-8111-111111111111";
let root;

before(() => { root = fs.mkdtempSync(path.join(os.tmpdir(), "desktop-opens-as-")); });
after(() => fs.rmSync(root, { recursive: true, force: true }));

class FakeWindow {
  constructor(options) {
    this.options = options;
    this.webContents = Object.assign(new EventEmitter(), { mainFrame: { url: "file:///app/opens-as.html" } });
    this.closed = [];
    this.destroyed = false;
    this.focused = 0;
  }
  on(name, listener) { if (name === "closed") this.closed.push(listener); }
  loadFile(file) { this.file = file; }
  focus() { this.focused += 1; }
  isDestroyed() { return this.destroyed; }
  close() {
    if (this.destroyed) return;
    this.destroyed = true;
    for (const listener of this.closed) listener();
  }
}

// Electron's ipcMain refuses a second handler on one channel; so does this one.
function fakeIpc() {
  const handlers = new Map();
  return {
    handlers,
    handle(channel, fn) {
      if (handlers.has(channel)) throw new Error(`second handler for ${channel}`);
      handlers.set(channel, fn);
    },
    removeHandler(channel) { handlers.delete(channel); },
  };
}

function world(name, { views = () => null, mainWindow = () => null, lib = (module) => module } = {}) {
  const dir = fs.mkdtempSync(path.join(root, `${name}-`));
  const windows = [];
  const loads = [];
  const ipcMain = fakeIpc();
  const glue = createOpensAs({
    BrowserWindow: class extends FakeWindow { constructor(options) { super(options); windows.push(this); } },
    ipcMain, file: path.join(dir, "files-edition", "opens-as.json"), userData: dir, scope: SCOPE, nativeDir: NATIVE, views, mainWindow,
    load: async (file) => { loads.push(file); return lib(await import(pathToFileURL(path.join(NATIVE, file)).href)); },
  });
  const fromBox = () => ({ sender: windows.at(-1).webContents, senderFrame: windows.at(-1).webContents.mainFrame });
  const call = (channel, ...args) => ipcMain.handlers.get(channel)(fromBox(), ...args);
  // The box opens once the module is read: a few turns of the loop, never a fixed sleep.
  async function boxOpen(count = 1) {
    for (let turn = 0; turn < 100 && windows.length < count; turn += 1) await new Promise(setImmediate);
    assert.equal(windows.length, count, "main's box opened");
    return windows.at(-1);
  }
  const partitionOf = () => Object.values(JSON.parse(fs.readFileSync(path.join(dir, "files-edition", "opens-as.json"), "utf8")).apps)[0]?.partition;
  const folderOf = (partition) => partitionDir(dir, programPartition(SCOPE, partition));
  return { dir, glue, windows, loads, ipcMain, call, boxOpen, partitionOf, folderOf };
}

async function chooseThrough(w, programId, answer) {
  const pending = w.glue.choose(programId, "Slack");
  await w.boxOpen(w.windows.length + 1);
  await w.call("opensAsBox:answer", answer);
  return pending;
}

const appIdOf = async (programId) => (await import(pathToFileURL(path.join(NATIVE, "opensAs.mjs")).href)).programAppId(programId);

describe("before the owner asks (the owner's 2026-12-17 condition)", () => {
  it("loads no module, opens no window, adds no channel and writes no file", async () => {
    const w = world("idle");
    const view = { apps: [{ id: SLACK, name: "Slack" }] };
    assert.equal(await w.glue.decorate(view), view);
    assert.equal(await w.glue.find("program-0123456789ab"), null);
    // The app views' start sweep asks this at every launch.
    assert.deepEqual(await w.glue.partitions(), []);
    assert.deepEqual(await w.glue.storageOf(SLACK), { ok: true, bytes: 0 });
    await w.glue.forget(SLACK);
    assert.deepEqual([w.loads, w.windows.length, w.ipcMain.handlers.size], [[], 0, 0]);
    assert.equal(fs.existsSync(path.join(w.dir, "files-edition")), false);
  });
});

describe("main's own box (OR11, OR12, OR17)", () => {
  it("names the program, keeps the box open on a refused address and stores the one it accepts", async () => {
    const w = world("box");
    const pending = w.glue.choose(SLACK, "Slack");
    const box = await w.boxOpen();
    assert.deepEqual([box.options.webPreferences.sandbox, box.options.webPreferences.contextIsolation, box.options.webPreferences.nodeIntegration], [true, true, false]);
    assert.match(box.options.webPreferences.partition, /^[a-z-]+$/u, "an in-memory partition: the box keeps nothing on disk");
    // OR38 (b): a session is never torn down, so main's boxes share the attached-databases box's one.
    assert.match(fs.readFileSync(path.join(__dirname, "..", "desktop-mounts-window.js"), "utf8"), new RegExp(`partition: "${box.options.webPreferences.partition}"`, "u"));
    assert.deepEqual([box.options.parent, box.options.modal], [undefined, undefined], "no app window to sit on: a window of its own");
    assert.equal(path.basename(box.file), "opens-as.html");
    assert.deepEqual(await w.call("opensAsBox:state"), { name: "Slack", current: { kind: "program" } });
    // D2 (0.6.109): a refusal is an answer to the box, never a throw that main logs as an error.
    const refused = await w.call("opensAsBox:answer", { address: "http://app.slack.com" });
    assert.deepEqual([refused.ok, refused.reason], [false, "refused"]);
    assert.match(refused.why, /only an https address/u);
    assert.equal(box.destroyed, false, "the owner can type again");
    await w.call("opensAsBox:answer", { address: "https://app.slack.com/client/T01" });
    const appId = await appIdOf(SLACK);
    assert.deepEqual(await pending, { ok: true, opensAs: { kind: "web", origin: "https://app.slack.com", appId } });
    assert.deepEqual([box.destroyed, w.ipcMain.handlers.size], [true, 0], "closing the box takes its channels away");
    assert.deepEqual((await w.glue.decorate({ apps: [{ id: SLACK, name: "Slack" }] })).apps[0].opensAs, { kind: "web", origin: "https://app.slack.com", appId });
    assert.deepEqual(await w.glue.find(appId), { programId: SLACK, origin: "https://app.slack.com", partition: w.partitionOf() });
    assertOwnerOnly(path.join(w.dir, "files-edition", "opens-as.json"));
    const again = w.glue.choose(SLACK, "Slack");
    await w.boxOpen(2);
    assert.deepEqual(await w.call("opensAsBox:state"), { name: "Slack", current: { kind: "web", origin: "https://app.slack.com", appId } });
    await w.call("opensAsBox:answer", "cancel");
    assert.deepEqual(await again, { ok: false, reason: "cancelled" });
  });

  it("offers a local address to Private apps and answers the page with main's own reading of it, storing nothing (D1, OR5)", async () => {
    const w = world("local");
    const file = path.join(w.dir, "files-edition", "opens-as.json");
    const pending = w.glue.choose(SLACK, "Slack");
    const box = await w.boxOpen();
    const offer = await w.call("opensAsBox:answer", { address: " localhost:3000 " });
    assert.deepEqual([offer.ok, offer.reason, offer.address], [false, "local", "http://localhost:3000/"]);
    assert.match(offer.why, /Private apps/u);
    assert.equal(box.destroyed, false, "the box shows the offer and waits for the owner");
    // A public address never becomes a Private app, whatever the box sends.
    const publicOne = await w.call("opensAsBox:answer", { address: "https://app.slack.com", private: true });
    assert.deepEqual([publicOne.ok, publicOne.reason, box.destroyed], [false, "refused", false]);
    assert.equal(fs.existsSync(file), false);
    await w.call("opensAsBox:answer", { address: " localhost:3000 ", private: true });
    assert.deepEqual(await pending, { ok: true, private: { name: "Slack", address: "http://localhost:3000/" } });
    assert.deepEqual([box.destroyed, w.ipcMain.handlers.size], [true, 0]);
    assert.equal(fs.existsSync(file), false, "a local address is never a program's opens-as (OR5)");
    assert.equal(await w.glue.find(await appIdOf(SLACK)), null);
  });

  it("answers its own top frame only", async () => {
    const w = world("sender");
    const pending = w.glue.choose(SLACK, "Slack");
    const box = await w.boxOpen();
    const other = { mainFrame: { url: "file:///app/opens-as.html" } };
    const answer = w.ipcMain.handlers.get("opensAsBox:answer");
    for (const event of [
      { sender: other, senderFrame: other.mainFrame },
      { sender: box.webContents, senderFrame: { url: "file:///app/opens-as.html" } },
    ]) {
      await assert.rejects(answer(event, { address: "https://evil.example" }), /not the opens-as box/);
    }
    box.webContents.mainFrame.url = "https://evil.example/";
    await assert.rejects(w.call("opensAsBox:state"), /not the opens-as box/);
    await assert.rejects(w.call("opensAsBox:answer", { address: "https://evil.example" }), /not the opens-as box/);
    box.close();
    assert.deepEqual(await pending, { ok: false, reason: "cancelled" });
    assert.equal(fs.existsSync(path.join(w.dir, "files-edition", "opens-as.json")), false);
  });

  it("sits on the app's window, which waits for the answer, and closes when its page dies", async () => {
    const app = { isDestroyed: () => false };
    const w = world("modal", { mainWindow: () => app });
    const pending = w.glue.choose(SLACK, "Slack");
    const box = await w.boxOpen();
    assert.deepEqual([box.options.parent, box.options.modal], [app, true]);
    // A modal box on macOS has no close button of its own: a dead page must not leave the app window disabled.
    box.webContents.emit("render-process-gone");
    assert.deepEqual([await pending, box.destroyed, w.ipcMain.handlers.size], [{ ok: false, reason: "cancelled" }, true, 0]);
  });

  it("answers cancelled for a closed box and for a second ask, unknown_app for an id main never made", async () => {
    const w = world("cancel");
    const first = w.glue.choose(SLACK, "Slack");
    const box = await w.boxOpen();
    for (let ask = 0; ask < 5; ask += 1) assert.deepEqual(await w.glue.choose(SLACK, "Slack"), { ok: false, reason: "cancelled" });
    assert.deepEqual([w.windows.length, box.focused], [1, 0], "one box at a time, and a page that asks again moves no window");
    box.close();
    assert.deepEqual(await first, { ok: false, reason: "cancelled" });
    for (const bad of ["../x", "program-0123456789ab", "", 7]) assert.deepEqual(await w.glue.choose(bad, "x"), { ok: false, reason: "unknown_app" });
    assert.equal(w.windows.length, 1);
  });
});

describe("what a program stored at an address (AO31, AO39, OR15)", () => {
  it("reports its disk use, empties its one partition in place on a new address and drops it on 'Open as the program' (OR11)", async () => {
    const calls = [];
    const emptied = (partition) => { for (const name of fs.readdirSync(w.folderOf(partition))) fs.rmSync(path.join(w.folderOf(partition), name), { recursive: true, force: true }); };
    const w = world("rotate", { views: () => ({
      clearProgram: async (appId, partition) => { calls.push(["clear", appId, partition]); emptied(partition); },
      forgetProgram: async (appId, partition) => { calls.push(["forget", appId, partition]); fs.rmSync(w.folderOf(partition), { recursive: true, force: true }); },
    }) });
    const appId = await appIdOf(SLACK);
    await chooseThrough(w, SLACK, { address: "https://app.slack.com" });
    const first = w.partitionOf();
    fs.mkdirSync(path.join(w.folderOf(first), "Local Storage"), { recursive: true });
    fs.writeFileSync(path.join(w.folderOf(first), "Local Storage", "leveldb"), Buffer.alloc(1234));
    assert.deepEqual(await w.glue.storageOf(SLACK), { ok: true, bytes: 1234 });
    await chooseThrough(w, SLACK, { address: "https://app.slack.com/other" });
    assert.deepEqual(calls, [], "the same origin keeps what it stored");
    for (let change = 1; change <= 20; change += 1) {
      fs.writeFileSync(path.join(w.folderOf(first), "Cookies"), Buffer.alloc(99));
      await chooseThrough(w, SLACK, { address: `https://app${change}.example.com` });
      assert.equal(w.partitionOf(), first, `change ${change}: the same partition, so no second session is left behind`);
      assert.deepEqual(await w.glue.storageOf(SLACK), { ok: true, bytes: 0 }, `change ${change}: nothing the old address stored is left`);
    }
    assert.deepEqual(calls, Array.from({ length: 20 }, () => ["clear", appId, first]));
    assert.equal(fs.readdirSync(path.join(w.dir, "Partitions")).length, 1, "one partition folder, however often the address moves");
    fs.writeFileSync(path.join(w.folderOf(first), "Cookies"), Buffer.alloc(99));
    assert.deepEqual(await chooseThrough(w, SLACK, "program"), { ok: true, opensAs: { kind: "program" } });
    assert.deepEqual(calls.at(-1), ["forget", appId, first]);
    assert.deepEqual([await w.glue.storageOf(SLACK), await w.glue.find(appId), fs.existsSync(w.folderOf(first))], [{ ok: true, bytes: 0 }, null, false]);
  });

  it("opens as the program when what the old address stored cannot be emptied, and tells the box (OR11)", async () => {
    const calls = [];
    const w = world("fail-closed", { views: () => ({
      clearProgram: async () => { throw new Error("network service gone"); },
      forgetProgram: async (appId, partition) => { calls.push([appId, partition]); },
    }) });
    await chooseThrough(w, SLACK, { address: "https://app.slack.com" });
    const first = w.partitionOf();
    const pending = w.glue.choose(SLACK, "Slack");
    const box = await w.boxOpen(2);
    const failed = await w.call("opensAsBox:answer", { address: "https://slack.com" });
    assert.deepEqual([failed.ok, failed.reason], [false, "not_cleared"]);
    assert.match(failed.why, /could not be emptied.*network service gone/u);
    assert.equal(await w.glue.find(await appIdOf(SLACK)), null, "the new address never opens over the old one's logins");
    assert.deepEqual(calls, [[await appIdOf(SLACK), first]]);
    assert.equal(box.destroyed, false, "the box shows why and stays open");
    await w.call("opensAsBox:answer", "cancel");
    assert.deepEqual(await pending, { ok: false, reason: "cancelled" });
  });

  it("walks a program's folder once for asks that arrive together (OR15)", async () => {
    let walks = 0;
    const w = world("coalesce", { lib: (module) => ({ ...module, storageBytes: async (dir) => { walks += 1; await new Promise(setImmediate); return module.storageBytes(dir); } }) });
    await chooseThrough(w, SLACK, { address: "https://app.slack.com" });
    fs.mkdirSync(w.folderOf(w.partitionOf()), { recursive: true });
    fs.writeFileSync(path.join(w.folderOf(w.partitionOf()), "Cookies"), Buffer.alloc(7));
    const answers = await Promise.all(Array.from({ length: 10 }, () => w.glue.storageOf(SLACK)));
    assert.deepEqual([walks, answers], [1, Array.from({ length: 10 }, () => ({ ok: true, bytes: 7 }))]);
    assert.deepEqual(await w.glue.storageOf(SLACK), { ok: true, bytes: 7 });
    assert.equal(walks, 2, "a later ask walks again");
  });

  it("removes the folder itself when no app view runs, and forgets a program the owner removed", async () => {
    const w = world("no-views");
    await chooseThrough(w, SLACK, { address: "https://app.slack.com" });
    const first = w.partitionOf();
    fs.mkdirSync(w.folderOf(first), { recursive: true });
    fs.writeFileSync(path.join(w.folderOf(first), "Cookies"), Buffer.alloc(10));
    await w.glue.forget(SLACK);
    assert.deepEqual([fs.existsSync(w.folderOf(first)), await w.glue.storageOf(SLACK), await w.glue.find(await appIdOf(SLACK))], [false, { ok: true, bytes: 0 }, null]);
  });
});
