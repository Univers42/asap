"use strict";
// groot ADR 0092 F15: a workspace folder open on another computer is reported, never obeyed,
// and the lock file itself never reads as a page change.
const { describe, it, before } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { pathToFileURL } = require("node:url");

const load = (file) => import(pathToFileURL(path.join(__dirname, "..", "native", file)).href);

describe("folder lock (F15)", () => {
  let lock;
  before(async () => { lock = await load("folderLock.mjs"); });
  const folder = () => fs.mkdtempSync(path.join(os.tmpdir(), "asap-lock-"));
  const plant = (dir, held) => fs.writeFileSync(path.join(dir, lock.LOCK_FILE), JSON.stringify(held));
  const T = Date.parse("2026-12-09T10:00:00Z");

  it("reports a fresh lock from another host, then holds the folder itself", () => {
    const dir = folder();
    plant(dir, { host: "laptop", pid: 7, at: new Date(T - 1000).toISOString() });
    const claim = lock.claimFolder(dir, { host: "desk", pid: 1, now: () => T });
    assert.deepEqual(claim.check(), { host: "laptop", since: new Date(T - 1000).toISOString() });
    assert.equal(JSON.parse(fs.readFileSync(path.join(dir, lock.LOCK_FILE), "utf8")).host, "desk");
  });

  it("ignores a stale lock, its own host, and a corrupt file", () => {
    const dir = folder();
    const claim = lock.claimFolder(dir, { host: "desk", pid: 1, now: () => T });
    plant(dir, { host: "laptop", pid: 7, at: new Date(T - lock.STALE_MS - 1).toISOString() });
    assert.equal(claim.check(), null);
    plant(dir, { host: "desk", pid: 99, at: new Date(T).toISOString() });
    assert.equal(claim.check(), null);
    fs.writeFileSync(path.join(dir, lock.LOCK_FILE), "{not json");
    assert.equal(claim.check(), null);
  });

  it("release removes only this process's lock", () => {
    const dir = folder();
    const file = path.join(dir, lock.LOCK_FILE);
    const claim = lock.claimFolder(dir, { host: "desk", pid: 1, now: () => T });
    claim.check();
    plant(dir, { host: "laptop", pid: 7, at: new Date(T).toISOString() });
    claim.release();
    assert.ok(fs.existsSync(file), "another host's lock stays");
    claim.check();
    claim.release();
    assert.ok(!fs.existsSync(file));
  });

  it("guardFolders tells once per other host and releases on stop", () => {
    const a = folder();
    const b = folder();
    plant(b, { host: "laptop", pid: 7, at: new Date(T).toISOString() });
    const told = [];
    const stop = lock.guardFolders({ folders: () => [a, b], host: "desk", pid: 1, now: () => T, every: 3_600_000, onElsewhere: (x) => told.push(x) });
    assert.deepEqual(told, [{ dir: b, host: "laptop", since: new Date(T).toISOString() }]);
    stop();
    assert.ok(!fs.existsSync(path.join(a, lock.LOCK_FILE)) && !fs.existsSync(path.join(b, lock.LOCK_FILE)));
  });

  it("the lock file is not a page change to the watcher", async () => {
    const { watchWorkspace } = await load("workspaceWatch.mjs");
    const dir = folder();
    let pokes = 0;
    const store = { reconcile: () => { pokes += 1; }, takeChanges: () => ({ changed: [], removed: [] }) };
    const wait = (ms) => new Promise((r) => setTimeout(r, ms));
    const w = watchWorkspace({ root: dir, store, onChange: () => {}, debounceMs: 50 });
    // WHY the count is drained, not read after a fixed 300 ms: macOS hands a new watch the
    // folder's own creation (EB14, 68bd8fab0), which can land late on a loaded runner and read
    // as a second poke. An assert thrown before close() kept the watch open, and the file never
    // exited: the macOS job hung to its 15 min limit (run 50332270757). The page is written
    // again until seen: a write made before FSEvents has started is dropped (5 of 100 under
    // load on a Mac); the product's periodic rescan covers that, this test does not wait for it.
    const quiet = async () => { for (let seen = -1; seen !== pokes; ) { seen = pokes; await wait(150); } };
    try {
      for (let waited = 0; pokes === 0 && waited < 5000; waited += 250) {
        fs.writeFileSync(path.join(dir, "seen.omd"), `x${waited}`);
        await wait(250);
      }
      assert.ok(pokes > 0, "a page write is seen");
      await quiet();
      const before = pokes;
      const claim = lock.claimFolder(dir, { host: "desk", pid: 1 });
      claim.check();
      claim.check();
      claim.release();
      await wait(600);
      assert.equal(pokes, before, "the lock file poked the watcher");
    } finally { w.close(); }
  });
});
