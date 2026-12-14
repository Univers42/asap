// The closed `why` set of a local refusal (WRITES-CONTRACT.md "why"): each why travels with its code,
// an unknown why is a programming error, and a refusal with no why stays a bare code.
const { describe, test } = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const { pathToFileURL } = require("node:url");

const load = (name) => import(pathToFileURL(path.join(__dirname, "..", "native", name)).href);

describe("why", () => {
  test("each local why answers with the code the contract pairs it with", async () => {
    const { refusalOf, refusedFor } = await load("hostFsWhy.mjs");
    const pairs = { "no-trash": "Io", link: "Unsupported", git: "PermissionDenied", page: "ReadOnly", "too-large": "TooLarge" };
    for (const [why, error] of Object.entries(pairs)) assert.deepEqual(refusalOf(refusedFor(why)), { error, why }, why);
  });

  test("a why outside the closed set throws instead of reaching the frame", async () => {
    const { refusedFor } = await load("hostFsWhy.mjs");
    assert.throws(() => refusedFor("because"), /because/);
  });

  test("a refusal without a why stays the bare code, an errno included", async () => {
    const { refusalOf } = await load("hostFsWhy.mjs");
    const { fsFail } = await load(".generated/hostfs/fs-errors.mjs");
    assert.deepEqual(refusalOf(fsFail("ReadOnly")), { error: "ReadOnly" });
    assert.deepEqual(refusalOf(Object.assign(new Error("x"), { code: "ENOENT" })), { error: "NotFound" });
  });
});
