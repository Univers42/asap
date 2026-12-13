"use strict";
// node:test runs a test's after-hooks in registration order, so a temp tree registered before
// the link that writes into it was removed first and the link's retry recreated it. Cleanups
// registered here run last-in first-out, each awaited, like a stack of `finally` blocks.
const stacks = new WeakMap();

function defer(t, cleanup) {
  let stack = stacks.get(t);
  if (!stack) {
    stack = [];
    stacks.set(t, stack);
    t.after(async () => {
      while (stack.length) await stack.pop()();
    });
  }
  stack.push(cleanup);
}

module.exports = { defer };
