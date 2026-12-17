"use strict";

// PP7d: every box main shows hides the program panes first and brings them back after its answer.

const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const { createBoxCover } = require("../desktop-box-cover");

function recorder() {
  const order = [];
  const dialog = {
    showMessageBox: async (...args) => { order.push(["box", ...args]); return { response: 1 }; },
    showOpenDialog: async () => { order.push(["open"]); throw new Error("portal gone"); },
    showSaveDialog: async () => { order.push(["save"]); return { canceled: true }; },
    showErrorBox: (...args) => order.push(["error", ...args]),
    showMessageBoxSync: () => 0,
  };
  const hook = async () => { order.push(["cover"]); return async () => order.push(["uncover"]); };
  return { order, dialog, hook };
}

describe("box cover (PP7d)", () => {
  it("passes a box through untouched while no pane registered", async () => {
    const { order, dialog } = recorder();
    const boxes = createBoxCover(dialog);
    assert.deepEqual(await boxes.dialog.showMessageBox("win", { message: "m" }), { response: 1 });
    assert.deepEqual(order, [["box", "win", { message: "m" }]]);
    boxes.dialog.showErrorBox("t", "c");
    assert.equal(boxes.dialog.showMessageBoxSync(), 0);
  });

  it("covers before the box and uncovers after its answer, a failed box included", async () => {
    const { order, dialog, hook } = recorder();
    const boxes = createBoxCover(dialog);
    boxes.coverWith(hook);
    await boxes.dialog.showMessageBox({ message: "m" });
    await assert.rejects(boxes.dialog.showOpenDialog({}), /portal gone/);
    await boxes.dialog.showSaveDialog({});
    assert.deepEqual(order, [["cover"], ["box", { message: "m" }], ["uncover"], ["cover"], ["open"], ["uncover"], ["cover"], ["save"], ["uncover"]]);
  });

  it("still shows the box when the cover fails, and stops covering once unregistered", async () => {
    const { order, dialog } = recorder();
    const boxes = createBoxCover(dialog);
    const stop = boxes.coverWith(async () => { throw new Error("X gone"); });
    assert.deepEqual(await boxes.dialog.showMessageBox({}), { response: 1 });
    stop();
    boxes.coverWith(recorder().hook)();
    await boxes.dialog.showSaveDialog({});
    assert.deepEqual(order, [["box", {}], ["save"]]);
  });
});

// Caveat: a text census; a Sync box reached through a renamed alias of `dialog` is not seen.
describe("uncovered boxes (PP7d)", () => {
  const fs = require("node:fs");
  const path = require("node:path");
  // The only boxes that block main's loop, so no X round trip can hide a pane first.
  const KNOWN = new Map([
    ["main.js", "launch: the workspace folders failed before any pane can exist"],
    ["desktop-update-ipc.js", "quit: a failed update, while will-quit hands every program back"],
  ]);

  it("PP7d no runtime file shows a Sync box or an error box beyond the known two", () => {
    const root = path.join(__dirname, "..");
    const sources = [...fs.readdirSync(root).filter((f) => f.endsWith(".js")),
      ...fs.readdirSync(path.join(root, "native")).filter((f) => /\.m?js$/.test(f)).map((f) => path.join("native", f))];
    const callers = sources.filter((file) => /\bshow\w*Sync\s*\(|\bshowErrorBox\s*\(/.test(fs.readFileSync(path.join(root, file), "utf8")));
    assert.deepEqual(callers.sort(), [...KNOWN.keys()].sort());
  });
});
