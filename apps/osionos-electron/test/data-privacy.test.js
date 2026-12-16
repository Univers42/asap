"use strict";
// ASAP's own data stays this account's (asap #265): the data folder is tightened back to 700 at launch
// and the workspace list is written 0600 whatever mode it had.
const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const { keepDataPrivate } = require("../desktop-data-privacy");

const posixOnly = { skip: process.platform === "win32" && "no POSIX modes on Windows" };
const modeOf = (p) => fs.statSync(p).mode & 0o777;

describe("ASAP's data folder and list stay private (#265)", posixOnly, () => {
  it("leaves a 700 folder, tightens a loosened one, follows a link, and refuses another owner's", (t) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "data-privacy-"));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    fs.chmodSync(dir, 0o700);
    assert.equal(keepDataPrivate(dir), "private");
    fs.chmodSync(dir, 0o755);
    assert.equal(keepDataPrivate(dir), "repaired");
    assert.equal(modeOf(dir), 0o700);
    const link = `${dir}-link`;
    fs.symlinkSync(dir, link);
    t.after(() => fs.rmSync(link, { force: true }));
    fs.chmodSync(dir, 0o775);
    assert.equal(keepDataPrivate(link), "repaired");
    assert.equal(modeOf(dir), 0o700);
    assert.equal(keepDataPrivate(dir, { uid: process.getuid() + 1 }), "not-yours");
    assert.equal(keepDataPrivate(dir, { platform: "win32" }), "unchecked");
  });

  it("writes workspaces.json 0600, even over a 664 file", async (t) => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), "data-privacy-list-"));
    t.after(() => fs.rmSync(home, { recursive: true, force: true }));
    const { writePage } = await import(pathToFileURL(path.join(__dirname, "..", "native", "workspaceFs.mjs")).href);
    const list = path.join(home, "workspaces.json");
    fs.writeFileSync(list, "{}\n", { mode: 0o664 });
    fs.chmodSync(list, 0o664);
    writePage(list, "{ \"workspaces\": [] }\n", { mode: 0o600 });
    assert.equal(modeOf(list), 0o600);
    const page = path.join(home, "page.omd");
    fs.writeFileSync(page, "x");
    fs.chmodSync(page, 0o664);
    writePage(page, "y");
    assert.equal(modeOf(page), 0o664, "a page keeps its own mode");
  });
});
