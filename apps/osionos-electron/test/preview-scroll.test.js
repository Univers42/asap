"use strict";
// ADR 0112 HL10: a live reload keeps the scroll position. Capture and restore run in one fixed
// isolated world from constant sources; what comes back is a number or nothing, clamped at 0.
const test = require("node:test");
const assert = require("node:assert/strict");
const { captureScroll, restoreScroll, SCROLL_WORLD, CAPTURE_SOURCE } = require("../desktop-preview-scroll.js");

function contents(answer) {
  const calls = [];
  return {
    calls,
    executeJavaScriptInIsolatedWorld: async (world, sources) => { calls.push({ world, code: sources.map((s) => s.code).join("") }); return answer; },
  };
}

test("HL10: capture asks the fixed world with the constant source and keeps finite numbers only", async () => {
  const cases = [
    [{ x: 12.6, y: 640 }, { x: 13, y: 640 }],
    [{ x: -5, y: 3 }, { x: 0, y: 3 }],
    [{ x: Number.NaN, y: 3 }, null],
    [{ x: 1, y: Infinity }, null],
    [{ x: "1", y: 2 }, null],
    ["oops", null],
    [null, null],
    [{ x: 1e12, y: 0 }, { x: 1e7, y: 0 }],
  ];
  for (const [answer, expected] of cases) {
    const wc = contents(answer);
    assert.deepEqual(await captureScroll(wc), expected, JSON.stringify(answer));
    assert.deepEqual(wc.calls, [{ world: SCROLL_WORLD, code: CAPTURE_SOURCE }]);
  }
});

test("HL10: a capture that throws (the view went away) is null, not a rejection", async () => {
  const wc = { executeJavaScriptInIsolatedWorld: async () => { throw new Error("destroyed"); } };
  assert.equal(await captureScroll(wc), null);
});

test("HL10: restore sends only validated integers into the constant source, in the same world", async () => {
  const wc = contents(true);
  await restoreScroll(wc, { x: 0, y: 640 });
  assert.equal(wc.calls.length, 1);
  assert.equal(wc.calls[0].world, SCROLL_WORLD);
  assert.match(wc.calls[0].code, /\(0,640\)\s*$/u);
  for (const bad of [null, { x: "0);alert(1);(", y: 0 }, { x: 1, y: Number.NaN }, { x: -1, y: 2.5 }]) {
    const other = contents(true);
    await restoreScroll(other, bad);
    assert.ok(other.calls.every((call) => /\(\d+,\d+\)\s*$/u.test(call.code)), JSON.stringify(bad));
  }
});

test("HL10: the sources read the isolated world's own window, never a page global by name", () => {
  const { RESTORE_SOURCE } = require("../desktop-preview-scroll.js");
  assert.match(CAPTURE_SOURCE, /scrollingElement/u);
  assert.match(RESTORE_SOURCE, /ResizeObserver/u);
  assert.match(RESTORE_SOURCE, /setTimeout\(end, 3000\)/u, "the retries give up after 3 s");
  assert.ok(SCROLL_WORLD > 0 && SCROLL_WORLD !== 999, "not the main world, not Electron's preload world");
});
