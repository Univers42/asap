"use strict";

// The main-side half of the helper line protocol (S10 MD25): a bad argument is refused before it
// is written, and only a JSON object with a positive integer id counts as an answer.

const { describe, it } = require("node:test");
const assert = require("node:assert/strict");

const load = () => import("../native/macDockProtocol.mjs");

describe("macDockProtocol encode", () => {
  it("writes one line per request", async () => {
    const { encode } = await load();
    assert.equal(encode(1, "ping"), "1 ping\n");
    assert.equal(encode(7, "set", [42, -10.5, 0, 800, 600]), "7 set 42 -10.5 0 800 600\n");
    assert.equal(encode(8, "trust", ["prompt"]), "8 trust prompt\n");
  });

  it("refuses unknown commands, bad ids and wrong argument counts", async () => {
    const { encode } = await load();
    assert.throws(() => encode(1, "activate", [42]), /unknown command/u);
    assert.throws(() => encode(1, "__proto__"), /unknown command/u);
    assert.throws(() => encode(0, "ping"), /bad id/u);
    assert.throws(() => encode(1.5, "ping"), /bad id/u);
    assert.throws(() => encode(1, "hide"), /takes 1/u);
    assert.throws(() => encode(1, "ping", [1]), /takes 0/u);
  });

  it("refuses NaN, infinities, huge, negative and fractional numbers where they do not belong", async () => {
    const { encode } = await load();
    for (const args of [[NaN, 0, 0, 1, 1], [42, Infinity, 0, 1, 1], [42, 0, 2e6, 1, 1], [42, 0, 0, 0, 1], [42, 0, 0, 1, -1], [-1, 0, 0, 1, 1], [1.5, 0, 0, 1, 1], ["42", 0, 0, 1, 1]]) {
      assert.throws(() => encode(1, "set", args), /argument/u, JSON.stringify(args));
    }
    assert.throws(() => encode(1, "order", [0, 3]), /argument 0/u);
    assert.throws(() => encode(1, "order", [2 ** 32, 3]), /argument 0/u);
    assert.throws(() => encode(1, "bind", [42, 1001]), /argument 1/u);
    assert.throws(() => encode(1, "trust", ["yes"]), /argument 0/u);
  });

  it("LB16 the follow carries the extrapolation toggle as a seventh argument, 0 or 1 and nothing else", async () => {
    const { encode } = await load();
    assert.equal(encode(3, "follow", [5, 42, 10, 40, -400, -400, 0]), "3 follow 5 42 10 40 -400 -400 0\n");
    assert.equal(encode(4, "follow", [5, 42, 10, 40, -400, -400, 1]), "4 follow 5 42 10 40 -400 -400 1\n");
    assert.throws(() => encode(1, "follow", [5, 42, 10, 40, -400, -400]), /takes 7/u);
    for (const flag of [2, -1, 0.5, NaN, Infinity, true, false, "1", "0", null, undefined]) {
      assert.throws(() => encode(1, "follow", [5, 42, 10, 40, -400, -400, flag]), /argument 6 is not a flag/u, String(flag));
    }
  });
});

describe("macDockProtocol parseReply", () => {
  it("keeps an object with a positive integer id", async () => {
    const { parseReply } = await load();
    assert.deepEqual(parseReply('{"ok":true,"id":3}'), { ok: true, id: 3 });
  });

  it("drops anything else, including the helper's own empty completion line", async () => {
    const { parseReply } = await load();
    for (const line of ["", "not json", "[]", "null", "3", '{"ok":true}', '{"id":0}', '{"id":-1}', '{"id":1.5}', '{"id":"3"}']) {
      assert.equal(parseReply(line), null, line);
    }
  });
});
