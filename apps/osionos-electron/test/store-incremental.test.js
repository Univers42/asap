"use strict";
// The files edition's store at database scale (groot ruling asap-local-rows-ruling-2026-12-09):
// a pass reads only files whose stat key changed (RW1, RW2, RW11), each class of outside change
// is still seen (RW10), a store with a healthy watcher runs no pass until an event (RW3), and a
// change the watcher missed makes a patch answer 409 instead of overwriting it (RW5).
// Needs the bundled codec: CODEC_DEPS=<dir> node native/build-codec.mjs
const { describe, it, before } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const { syncBuiltinESMExports } = require("node:module");

// Every page file read, counted at fs itself: a parse cache alone would hide a re-read.
const fileReads = { n: 0 };
const realRead = fs.readFileSync;
fs.readFileSync = function countingRead(file, ...rest) {
  if (String(file).endsWith(".omd")) fileReads.n += 1;
  return realRead.call(this, file, ...rest);
};
syncBuiltinESMExports();

const NATIVE = path.join(__dirname, "..", "native");
const load = (file) => import(pathToFileURL(path.join(NATIVE, file)).href);
let codec, openWorkspace;
before(async () => {
  codec = await load(path.join(".generated", "omdCodec.mjs"));
  ({ openWorkspace } = await load("pageFiles.mjs"));
});

const HOUR_AGO = Date.now() / 1000 - 3600;

// Pages 10..10+n written by the store, aged past the racy window, then reopened with a codec
// that counts the files it parses.
function rig(n = 20) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "asap-incremental-"));
  const open = (c = codec) => openWorkspace({ root, workspaceId: "w1", ownerId: "u1", codec: c, trash: async (p) => fs.rmSync(p, { recursive: true }) });
  const first = open();
  for (let i = 10; i < 10 + n; i++) first.create({ id: `p${i}`, title: `Page ${i}`, content: [{ id: "t", type: "to_do", content: `task ${i}`, checked: false }] });
  const file = (i) => path.join(root, `Page ${i}.omd`);
  for (let i = 10; i < 10 + n; i++) fs.utimesSync(file(i), HOUR_AGO, HOUR_AGO);
  const counter = { reads: 0 };
  const counting = { ...codec, fileToPage: (...a) => { counter.reads += 1; return codec.fileToPage(...a); } };
  const store = open(counting);
  return { root, store, file, counter };
}

const titleOf = (store, id) => store.list().find((p) => p._id === id)?.title;
const retitle = (text, from, to) => text.replace(`title: "${from}"`, `title: "${to}"`);

describe("incremental store", () => {
  it("RW1/RW11: a second pass, list() and tasks() read no unchanged file", () => {
    const { store } = rig();
    fileReads.n = 0;
    assert.equal(store.list().length, 20);
    assert.equal(fileReads.n, 20, "the first pass reads each file once");
    store.invalidate();
    store.list();
    assert.equal(store.tasks().length, 20);
    assert.equal(fileReads.n, 20, "no unchanged file was read again");
  });

  it("RW10: a same-size edit with its mtime restored is seen", () => {
    const { store, file } = rig();
    store.list();
    fs.writeFileSync(file(11), retitle(fs.readFileSync(file(11), "utf8"), "Page 11", "Page XY"));
    fs.utimesSync(file(11), HOUR_AGO, HOUR_AGO);
    assert.equal(titleOf(store, "p11"), "Page XY");
  });

  it("RW10: a sync-style rename-over that keeps the old mtime is seen", () => {
    const { root, store, file } = rig();
    store.list();
    const tmp = path.join(root, ".sync-tmp");
    fs.writeFileSync(tmp, retitle(fs.readFileSync(file(12), "utf8"), "Page 12", "Synced!"));
    fs.utimesSync(tmp, HOUR_AGO, HOUR_AGO);
    fs.renameSync(tmp, file(12));
    assert.equal(titleOf(store, "p12"), "Synced!");
  });

  it("RW10: delete then create under the same name and size is seen", () => {
    const { store, file } = rig();
    store.list();
    const next = retitle(fs.readFileSync(file(13), "utf8"), "Page 13", "Again!!");
    fs.unlinkSync(file(13));
    fs.writeFileSync(file(13), next);
    fs.utimesSync(file(13), HOUR_AGO, HOUR_AGO);
    assert.equal(titleOf(store, "p13"), "Again!!");
  });

  it("RW10: an edit made after the watcher stopped is seen", () => {
    const { store, file } = rig();
    store.setWatched(true);
    store.list();
    store.setWatched(false);
    fs.writeFileSync(file(14), retitle(fs.readFileSync(file(14), "utf8"), "Page 14", "Unwatched"));
    assert.equal(titleOf(store, "p14"), "Unwatched");
  });

  it("RW10: one outside delete is reported as removed", () => {
    const { store, file } = rig();
    store.list();
    store.takeChanges();
    fs.unlinkSync(file(15));
    assert.equal(store.list().length, 19);
    assert.deepEqual(store.takeChanges(), { changed: [], removed: ["p15"] });
  });

  it("RW3: with a healthy watcher no pass runs until an event invalidates the store", () => {
    const { store, file, counter } = rig();
    store.setWatched(true);
    store.list();
    fs.writeFileSync(file(16), retitle(fs.readFileSync(file(16), "utf8"), "Page 16", "Evented"));
    const before = counter.reads;
    assert.equal(titleOf(store, "p16"), "Page 16", "served from the cache");
    assert.equal(counter.reads, before);
    store.invalidate();
    assert.equal(titleOf(store, "p16"), "Evented");
  });

  it("list() is one array until a write or an outside change", () => {
    const { store, file } = rig();
    const first = store.list();
    assert.equal(store.list(), first, "an unchanged pass keeps the array");
    store.patch("p10", { title: "Renamed" });
    const second = store.list();
    assert.notEqual(second, first);
    assert.equal(second.find((p) => p._id === "p10").title, "Renamed");
    fs.writeFileSync(file(18), retitle(fs.readFileSync(file(18), "utf8"), "Page 18", "Outside"));
    assert.equal(titleOf(store, "p18"), "Outside");
  });

  it("RW5: a patch over an edit the watcher missed answers 409 and keeps the edit", () => {
    const { store, file } = rig();
    store.setWatched(true);
    store.list();
    const outside = `${fs.readFileSync(file(17), "utf8")}\nAdded in another editor.\n`;
    fs.writeFileSync(file(17), outside);
    assert.throws(() => store.patch("p17", { content: [{ id: "b", type: "paragraph", content: "app" }] }), (e) => e.status === 409);
    assert.equal(fs.readFileSync(file(17), "utf8"), outside);
    assert.ok(store.takeChanges().changed.includes("p17"), "the missed change is reported");
  });
});
