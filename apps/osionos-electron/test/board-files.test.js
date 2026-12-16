"use strict";
// The board files a synced workspace folder carries (ruling embedded-brain-board EB14, EB15,
// EB20, EB21): written by other machines too, so nothing in them is trusted, and a save of one
// is not a page change.
const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { setTimeout: wait } = require("node:timers/promises");
const { boardsRig, sceneOf, BOARDS, load } = require("./support/boards-rig");

const SLUG = "abcd2345efgh";
const boardFile = (extra = {}) => JSON.stringify({ type: "asap-board", version: 1, title: "Synced", rev: 4, scene: sceneOf(2), ...extra });

async function synced(text, slug = SLUG) {
  const rig = await boardsRig();
  fs.mkdirSync(rig.dirOf(), { recursive: true });
  const file = path.join(rig.dirOf(), `${slug}.board.json`);
  fs.writeFileSync(file, text);
  return { ...rig, file };
}

describe("a board file another machine wrote", () => {
  it("is served under its file's name, whatever it says inside (EB20)", async () => {
    const { board, inWs } = await synced(boardFile({ slug: "zzzzzzzz9999", workspaceId: "elsewhere" }));
    const read = await board("GET", inWs(`/${SLUG}`));
    assert.deepEqual([read.status, read.json.slug, read.json.rev, read.json.title, read.json.elementCount], [200, SLUG, 4, "Synced", 2]);
    assert.equal(read.json.workspaceId, undefined);
    assert.equal((await board("GET", inWs("/zzzzzzzz9999"))).status, 404);
  });

  for (const [what, text] of [
    ["is not JSON", "{ nope"],
    ["is another kind of file", JSON.stringify({ type: "osidraw", version: 1, elements: [] })],
    ["holds an element with no id", boardFile({ scene: { type: "osidraw", version: 1, elements: [{ isDeleted: false }] } })],
    ["has a rev that is not a count", boardFile({ rev: "4" })],
    ["is past the scene cap", boardFile({ pad: "x".repeat(2 * 1024 * 1024 + 4096) })],
  ]) {
    it(`is refused and left as it is when it ${what}`, async () => {
      const { board, inWs, create, save, file } = await synced(text);
      assert.deepEqual([(await board("GET", inWs(`/${SLUG}`))).status, (await board("GET", inWs(`/${SLUG}`))).code], [422, "board_unreadable"]);
      assert.deepEqual((await board("GET", inWs(""))).json.boards, []);
      assert.equal((await create(SLUG)).status, 422);
      assert.equal((await save(SLUG, sceneOf(1), 4)).status, 422);
      assert.equal((await board("DELETE", inWs(`/${SLUG}`))).status, 422);
      assert.equal(fs.readFileSync(file, "utf8"), text);
    });
  }

  it("is listed again once it changes", async () => {
    const { board, inWs, file } = await synced(boardFile());
    assert.equal((await board("GET", inWs(""))).json.boards[0].title, "Synced");
    fs.writeFileSync(file, boardFile({ title: "Renamed on the other machine" }));
    assert.equal((await board("GET", inWs(""))).json.boards[0].title, "Renamed on the other machine");
  });
});

describe("a board's path", () => {
  it("is built from a checked slug only (EB21)", async () => {
    const { board, inWs, send, bearer, home } = await boardsRig();
    for (const slug of ["..%2F..%2Fescape", "abc", "ABCDEFGH1234", "abcd2345efgh.board", "%E0%A4%A"]) {
      const answer = await board("GET", inWs(`/${slug}`));
      assert.deepEqual([slug, answer.status, answer.code], [slug, 400, "bad_slug"]);
    }
    assert.equal((await send("GET", `${BOARDS}/a/b/c`, { bearer })).status, 404);
    assert.deepEqual(fs.readdirSync(home).sort(), ["Documents", "userData"]);
  });

  it("never follows a .whiteboards that is a link", { skip: process.platform === "win32" }, async () => {
    const { create, board, inWs, dirOf, home } = await boardsRig();
    const target = path.join(home, "elsewhere");
    fs.mkdirSync(target);
    fs.symlinkSync(target, dirOf());
    assert.deepEqual([(await create(SLUG)).status, (await create(SLUG)).code], [400, "bad_path"]);
    assert.equal((await board("GET", inWs(""))).code, "bad_path");
    assert.deepEqual(fs.readdirSync(target), []);
  });
});

describe("the board folder's upkeep", () => {
  it("clears the temps a killed save left, on the workspace's first board call (EB15)", async () => {
    const { board, inWs, dirOf } = await synced(boardFile());
    fs.writeFileSync(path.join(dirOf(), `${SLUG}.board.json.999.1.asap-tmp`), "half a board");
    assert.equal((await board("GET", inWs(""))).status, 200);
    assert.deepEqual(fs.readdirSync(dirOf()), [`${SLUG}.board.json`]);
  });

  it("leaves no temp behind a save", async () => {
    const { create, save, dirOf } = await boardsRig();
    await create(SLUG);
    await save(SLUG, sceneOf(5), 0);
    assert.deepEqual(fs.readdirSync(dirOf()), [`${SLUG}.board.json`]);
  });

  it("is not a page change: the folder watcher stays quiet on a board save (EB14)", async () => {
    const { watchWorkspace } = await load("workspaceWatch.mjs");
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "asap-watch-"));
    fs.mkdirSync(path.join(root, ".whiteboards"));
    let stale = 0;
    const store = { invalidate: () => { stale += 1; }, reconcile: () => {}, takeChanges: () => ({ changed: [], removed: [] }), setWatched: () => {} };
    const watcher = watchWorkspace({ root, store, onChange: () => {}, debounceMs: 10, rescanMs: 3_600_000 });
    // WHY a page is written first and the count is read after it: macOS hands a new watch the
    // folder's own creation, named by the folder (30 of 30 on a Mac, node 24), and on a loaded
    // runner that arrived after a fixed 100 ms, inside the board save's window. Events come in
    // order, so once this page's event is in, what the folder held before the watch is in too.
    const quiet = async () => { for (let seen = -1; seen !== stale; ) { seen = stale; await wait(150); } };
    try {
      fs.writeFileSync(path.join(root, "Settle.omd"), "a page");
      for (let waited = 0; stale === 0 && waited < 5000; waited += 20) await wait(20);
      assert.ok(stale > 0, "the watcher saw nothing at all, so a quiet board save would prove nothing");
      await quiet();
      const before = stale;
      fs.writeFileSync(path.join(root, ".whiteboards", `${SLUG}.board.json`), boardFile());
      fs.writeFileSync(path.join(root, ".whiteboards", `${SLUG}.png`), "png");
      await wait(300);
      assert.equal(stale, before, "a board save marked the page store stale");
      fs.writeFileSync(path.join(root, "Note.omd"), "a page");
      for (let waited = 0; stale === before && waited < 5000; waited += 20) await wait(20);
      assert.ok(stale > before, "the watcher went deaf after the board save");
    } finally { watcher.close(); }
  });
});
