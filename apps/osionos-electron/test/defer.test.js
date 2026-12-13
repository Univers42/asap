"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { defer } = require("./support/defer.js");

test("deferred cleanups run last-in first-out, each awaited before the next", async (t) => {
  const order = [];
  await t.test("registers three cleanups", (sub) => {
    defer(sub, () => order.push("tree"));
    defer(sub, async () => {
      await new Promise((resolve) => setTimeout(resolve, 20));
      order.push("link");
    });
    defer(sub, () => order.push("socket"));
  });
  assert.deepEqual(order, ["socket", "link", "tree"]);
});
