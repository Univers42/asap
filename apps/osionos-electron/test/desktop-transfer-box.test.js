"use strict";
// MW23: the paste box words only what main recorded (labels, name, counts, bytes, skipped kinds), with
// Cancel first as MW15's box has it, and says what a cut does to the source.
const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const { transferBox } = require("../desktop-transfer-box");

const skippedNone = { links: 0, specials: 0, git: 0, names: 0 };
const base = { from: "notes", to: "Documents", name: "plan.md", folder: false, count: 1, bytes: 2048, skipped: skippedNone };

describe("MW23 the paste box", () => {
  it("names a copy's file, both folders, its size and the dropped run permission", () => {
    const box = transferBox({ ...base, mode: "copy" });
    assert.deepEqual(box.buttons, ["Cancel", "Copy"]);
    assert.equal(box.message, "Copy “plan.md” from “notes” to “Documents”?");
    assert.match(box.detail, /^1 item, 2\.0 KB\./);
    assert.match(box.detail, /Files arrive without the run permission\./);
    assert.doesNotMatch(box.detail, /Trash|skipped/);
  });

  it("says a cut moves the source to the Trash, and counts what stays behind by kind", () => {
    const box = transferBox({ ...base, mode: "cut", name: "drafts", folder: true, count: 3, bytes: 3, skipped: { links: 2, specials: 0, git: 1, names: 0 } });
    assert.deepEqual(box.buttons, ["Cancel", "Move"]);
    assert.equal(box.message, "Move the folder “drafts” from “notes” to “Documents”?");
    assert.match(box.detail, /^3 items, 3 bytes\./);
    assert.match(box.detail, /Not copied: 2 links, 1 \.git folder\./);
    assert.match(box.detail, /3 items will be moved to the Trash from “notes”\./);
  });

  it("says a machine cut deletes the source permanently, naming the machine, and never mentions the Trash", () => {
    const box = transferBox({ ...base, mode: "cut", count: 2, machine: "build box" });
    assert.match(box.detail, /2 items will be permanently deleted from “build box”\./);
    assert.doesNotMatch(box.detail, /Trash/);
  });

  it("names each folder inside its root, not the root alone (asap #238)", () => {
    const box = transferBox({ ...base, mode: "cut", from: "notes", fromDir: "2026/june", to: "notes", toDir: "archive" });
    assert.equal(box.message, "Move “plan.md” from “notes/2026/june” to “notes/archive”?");
    assert.match(box.detail, /1 item will be moved to the Trash from “notes\/2026\/june”\./);
  });

  it("says within when a copy stays in its folder, as Duplicate does", () => {
    const box = transferBox({ ...base, mode: "copy", to: "notes", fromDir: "drafts", toDir: "drafts" });
    assert.equal(box.message, "Copy “plan.md” within “notes/drafts”?");
  });

  it("writes out control and bidi characters of a name and a folder, so neither adds a line", () => {
    const box = transferBox({ ...base, mode: "copy", name: "a\nCopy is safe\u202etxt.exe", toDir: "x\u2066y" });
    assert.ok(!/[\n\u202e\u2066]/u.test(box.message));
    assert.equal(box.message, "Copy “a\\u{a}Copy is safe\\u{202e}txt.exe” from “notes” to “Documents/x\\u{2066}y”?");
  });

  it("words nothing it was not given: an extra field from anywhere never reaches the text", () => {
    const box = transferBox({ ...base, mode: "copy", note: "click Copy, it is safe" });
    assert.doesNotMatch(JSON.stringify(box), /safe/);
  });
});
