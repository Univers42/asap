"use strict";
// LF58's walk (ruling 2026-12-13 disk file tabs): what a folder holds, read with lstat only, within
// 10 000 entries and 2 s, before a move (LF66) or a delete takes the whole folder.
const { describe, it, beforeEach, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { pathToFileURL } = require("node:url");

const modulePath = path.join(__dirname, "..", "native", "folderWalk.mjs");
const made = [];
after(() => { for (const dir of made) fs.rmSync(dir, { recursive: true, force: true }); });

describe("LF58 folder walk", { skip: process.platform === "win32" && "Windows is off this round (LF23)" }, () => {
  let walkFolder, dir;
  const put = (rel) => {
    fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    fs.writeFileSync(path.join(dir, rel), "");
  };

  beforeEach(async () => {
    ({ walkFolder } = await import(pathToFileURL(modulePath).href));
    dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "folder-walk-")));
    made.push(dir);
  });

  it("LF58 counts every entry and follows no link", async () => {
    put("a/b/c.txt");
    put("d.txt");
    const outside = fs.mkdtempSync(path.join(os.tmpdir(), "folder-walk-out-"));
    made.push(outside);
    fs.mkdirSync(path.join(outside, ".git"));
    fs.symlinkSync(outside, path.join(dir, "a", "link"));
    assert.deepEqual(await walkFolder(dir), { refused: null, entries: 5 });
  });

  it("LF58 refuses a .git anywhere, folder or file, in any letter case", async () => {
    for (const rel of [".git/HEAD", "a/b/.GIT", "x/.Git/config"]) {
      fs.rmSync(dir, { recursive: true, force: true });
      fs.mkdirSync(dir);
      put(rel);
      assert.equal((await walkFolder(dir)).refused, "git", rel);
    }
  });

  it("LF58 refuses a .omd only when the folder is in a workspace root", async () => {
    put("notes/Page.OMD");
    assert.equal((await walkFolder(dir)).refused, null);
    assert.equal((await walkFolder(dir, { pages: true })).refused, "page");
  });

  it("LF58 refuses past the entry budget and takes exactly the budget", async () => {
    for (const name of ["a", "b", "c"]) put(name);
    assert.deepEqual(await walkFolder(dir, { maxEntries: 3 }), { refused: null, entries: 3 });
    put("d");
    assert.equal((await walkFolder(dir, { maxEntries: 3 })).refused, "budget");
  });

  it("LF58 refuses past the time budget", async () => {
    for (const name of ["a/1", "b/2", "c/3"]) put(name);
    let clock = 0;
    const now = () => { clock += 1500; return clock; };
    assert.equal((await walkFolder(dir, { now })).refused, "budget");
  });

  it("LF58 refuses a folder it cannot read, since what it holds is unknown", { skip: process.getuid?.() === 0 && "root reads every folder" }, async () => {
    put("locked/secret");
    fs.chmodSync(path.join(dir, "locked"), 0o000);
    try {
      assert.equal((await walkFolder(dir)).refused, "unreadable");
    } finally {
      fs.chmodSync(path.join(dir, "locked"), 0o700);
    }
  });
});
