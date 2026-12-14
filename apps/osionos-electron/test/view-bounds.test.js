"use strict";
// Tests for desktop-view-bounds.js: one rect rule for every view laid over the main window
// (ADR 0111 BD10), and the terminal's answers unchanged by the move (node:test, CommonJS).
const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const { viewBounds } = require("../desktop-view-bounds");
const { toViewBounds } = require("../desktop-terminal-view");

const CONTENT = { x: 400, y: 300, width: 1280, height: 800 };
const TERMINAL_MIN = { width: 120, height: 60 };
const RECTS = [
  { x: 100, y: 80, width: 300, height: 200 }, { x: 0.4, y: 500.6, width: 640.2, height: 299.5 },
  { x: 1000, y: 600, width: 900, height: 900 }, { x: 0, y: 0, width: 119, height: 300 },
  { x: 0, y: 0, width: 300, height: 59 }, { x: 1250, y: 0, width: 300, height: 300 },
  { x: 2000, y: 0, width: 300, height: 300 }, { x: -1, y: 0, width: 300, height: 300 },
  { x: NaN, y: 0, width: 300, height: 300 }, { x: 0, y: 0, width: Infinity, height: 300 },
  { x: "0", y: 0, width: 300, height: 300 }, null, "0,0,300,300", [0, 0, 300, 300], { x: 0, y: 0 },
  { x: 0, y: 0, width: 120, height: 60 },
];

describe("viewBounds", () => {
  it("BD10: gives the terminal's exact answers for the terminal's minimum", () => {
    for (const zoom of [1, 1.25, 0.5, NaN, 0, -1]) {
      for (const rect of RECTS) {
        assert.deepEqual(viewBounds(rect, zoom, CONTENT, TERMINAL_MIN), toViewBounds(rect, zoom, CONTENT), `${JSON.stringify(rect)} @${zoom}`);
      }
    }
  });

  it("BD10: the minimum is the caller's", () => {
    const rect = { x: 0, y: 0, width: 200, height: 150 };
    assert.deepEqual(viewBounds(rect, 1, CONTENT, { width: 200, height: 150 }), { x: 0, y: 0, width: 200, height: 150 });
    assert.equal(viewBounds(rect, 1, CONTENT, { width: 201, height: 150 }), null);
    assert.equal(viewBounds(rect, 1, CONTENT, { width: 200, height: 151 }), null);
  });
});
