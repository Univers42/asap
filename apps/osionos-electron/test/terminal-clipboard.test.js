"use strict";
// The terminal view's menu Paste (ADR 0109 WB3): the view's page reads the clipboard only through
// main, and main answers only the view's own top frame, only while it is shown, and never inside
// the key hold (TP7) that follows anything the app's page drove.
const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const { KEY_HOLD_MS } = require("../desktop-terminal-view");
const { contents, event, setup } = require("./support/terminal-view-fakes");

const RECT = { x: 0, y: 500, width: 1280, height: 300 };
const shown = () => {
  const s = setup();
  s.terminal.placeFromApp(event(s.app), RECT);
  s.clock.t += KEY_HOLD_MS;
  return s;
};
const read = () => "echo hi";

describe("the terminal view's clipboard read", async () => {
  it("answers the shown view's top frame with what main read", async () => {
    const s = shown();
    assert.equal(await s.terminal.readClipboard(event(s.view().webContents), read), "echo hi");
  });

  it("answers nothing inside the key hold that follows a place or a show", async () => {
    const s = setup();
    s.terminal.placeFromApp(event(s.app), RECT);
    assert.equal(await s.terminal.readClipboard(event(s.view().webContents), read), "");
    s.clock.t += KEY_HOLD_MS - 1;
    assert.equal(await s.terminal.readClipboard(event(s.view().webContents), read), "");
    s.clock.t += 1;
    assert.equal(await s.terminal.readClipboard(event(s.view().webContents), read), "echo hi");
  });

  it("answers nothing to the app's page, a sub-frame, another view, or before any view exists", async () => {
    const none = setup();
    assert.equal(await none.terminal.readClipboard(event(contents(8, "app://terminal/index.html")), read), "");
    const s = shown();
    const wc = s.view().webContents;
    let reads = 0;
    const counted = () => { reads++; return "x"; };
    for (const e of [event(s.app), event(wc, { url: "app://terminal/index.html" }), event(contents(8, "app://terminal/index.html")), null]) {
      assert.equal(await s.terminal.readClipboard(e, counted), "");
    }
    assert.equal(reads, 0, "the clipboard is not even read for a refused sender");
  });

  it("answers nothing while the view is hidden", async () => {
    const s = shown();
    s.terminal.placeFromApp(event(s.app), null);
    assert.equal(await s.terminal.readClipboard(event(s.view().webContents), read), "");
  });

  it("answers nothing once the view's page left app://terminal", async () => {
    const s = shown();
    s.view().webContents.mainFrame.url = "https://example.com/";
    assert.equal(await s.terminal.readClipboard(event(s.view().webContents), read), "");
  });

  it("a non-string clipboard answers an empty string", async () => {
    const s = shown();
    assert.equal(await s.terminal.readClipboard(event(s.view().webContents), () => undefined), "");
  });

  // Measured in the files smoke 2026-12-14: Electron 44's clipboard.readText() answers a Promise,
  // so a string-only check refused every menu Paste.
  it("waits for a clipboard read that answers a Promise", async () => {
    const s = shown();
    assert.equal(await s.terminal.readClipboard(event(s.view().webContents), async () => "echo hi"), "echo hi");
  });
});
