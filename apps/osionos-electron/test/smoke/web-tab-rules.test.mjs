// Run: node --test apps/osionos-electron/test/smoke/web-tab-rules.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { memoryVerdict, offeredVerdict, skipLine, treeTotal } from "./web-tab-rules.mjs";

test("the public-page checks may not be SKIP in the host tour, and only there", () => {
  assert.match(skipLine("web-tab-public-page-cannot-reach-loopback", "no network", true), /^FAIL .* may not be SKIP: no network$/);
  assert.match(skipLine("web-tab-public-page-cannot-move-tab-to-loopback", "x", true), /^FAIL /);
  assert.match(skipLine("web-tab-public-name-resolving-to-loopback", "x", true), /^FAIL /);
  assert.match(skipLine("web-tab-public-page-cannot-reach-loopback", "no network", false), /^SKIP /);
  assert.match(skipLine("web-tab-memory", "no pid", true), /^SKIP web-tab-memory — no pid$/);
});

test("BD6: offered exactly when sandboxed; the tour always needs it", () => {
  assert.deepEqual([true, false].map((offered) => offeredVerdict({ offered, noSandbox: false, tour: false }).ok), [true, false]);
  assert.deepEqual(offeredVerdict({ offered: false, noSandbox: true, tour: false }), { ok: true, exempt: true, evidence: "offered false, --no-sandbox present" });
  assert.equal(offeredVerdict({ offered: true, noSandbox: true, tour: false }).ok, false);
  assert.equal(offeredVerdict({ offered: false, noSandbox: true, tour: true }).ok, false);
  assert.deepEqual(offeredVerdict({ offered: false, noSandbox: null, tour: false }).ok, false);
});

test("WM5 budgets: under 250 MB added open, under 100 MB kept after close", () => {
  assert.equal(memoryVerdict({ start: 402, open: 505, after: 428, method: "pss" }).ok, true);
  assert.equal(memoryVerdict({ start: 400, open: 650, after: 410, method: "pss" }).ok, false);
  assert.equal(memoryVerdict({ start: 400, open: 500, after: 500, method: "pss" }).ok, false);
  assert.equal(memoryVerdict({ start: 400, open: 649, after: 499, method: "pss" }).ok, true);
});

test("tree total walks the root's descendants only", () => {
  const rows = [{ pid: 1, ppid: 0, kb: 5, name: "init" }, { pid: 10, ppid: 1, kb: 100, name: "electron" },
    { pid: 11, ppid: 10, kb: 50, name: "renderer" }, { pid: 12, ppid: 11, kb: 7, name: "shell" }, { pid: 20, ppid: 1, kb: 999, name: "other" }];
  assert.equal(treeTotal(rows, 10).kb, 157);
  assert.equal(treeTotal(rows, 99), null);
});
