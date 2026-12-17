"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");

const load = () => import("../native/macDockRefusal.mjs");
const left = { x: 0, y: 0, width: 1440, height: 900 };
const right = { x: 1440, y: 0, width: 1920, height: 1080 };
const host = { x: 100, y: 100, width: 800, height: 600 };

test("MD14: fullscreen, Stage Manager and a host across two displays refuse, in that order", async () => {
  const { dockRefusal } = await load();
  const base = { fullScreen: false, bounds: host, displays: [left, right], stageManager: false };
  assert.equal(dockRefusal(base), null);
  assert.equal(dockRefusal({ ...base, fullScreen: true, stageManager: true }), "fullscreen");
  assert.equal(dockRefusal({ ...base, stageManager: true }), "stage_manager");
  assert.equal(dockRefusal({ ...base, bounds: { x: 1300, y: 0, width: 400, height: 300 } }), "two_displays");
  assert.equal(dockRefusal({ ...base, bounds: { x: 1440, y: 0, width: 400, height: 300 } }), null, "touching an edge is one display");
});

test("Stage Manager reads the WindowManager preference; unreadable reads as on", async () => {
  const { readStageManager } = await load();
  const answer = (error, out) => (file, args, options, done) => {
    assert.equal(file, "/usr/bin/defaults");
    assert.deepEqual(args, ["read", "com.apple.WindowManager", "GloballyEnabled"]);
    done(error, out);
  };
  assert.equal(await readStageManager(answer(null, "1\n")), true);
  assert.equal(await readStageManager(answer(null, "0\n")), false);
  const missing = Object.assign(new Error("The domain/default pair of (com.apple.WindowManager, GloballyEnabled) does not exist"), { code: 1 });
  assert.equal(await readStageManager(answer(missing)), false);
  assert.equal(await readStageManager(answer(Object.assign(new Error("timed out"), { killed: true, code: null }))), true);
});
