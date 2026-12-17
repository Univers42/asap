"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { createOneShotGrants, GRANT_MS } = require("../desktop-one-shot.js");

test("a grant admits its holder and value once, and nothing else", () => {
  const grants = createOneShotGrants();
  const wc = {};
  grants.grant(wc, "https://e.com/a.png");
  assert.equal(grants.take({}, "https://e.com/a.png"), false, "another holder");
  assert.equal(grants.take(wc, "https://e.com/b.png"), false, "another value");
  assert.equal(grants.take(wc, "https://e.com/a.png"), true);
  assert.equal(grants.take(wc, "https://e.com/a.png"), false, "spent");
});

test("a grant lapses after its window", () => {
  let clock = 0;
  const grants = createOneShotGrants({ now: () => clock });
  grants.grant("t1", "u");
  clock = GRANT_MS;
  assert.equal(grants.take("t1", "u"), false);
  grants.grant("t1", "u");
  clock += GRANT_MS - 1;
  assert.equal(grants.take("t1", "u"), true);
});
