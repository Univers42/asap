"use strict";
// The web search main checks and fills itself (ADR 0110 BD7), so the check does not rest on the page.

const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const { world } = require("./support/browser-world");

const REFUSED = { ok: false, reason: "refused-template" };
const TEMPLATE = "https://search.example/?q={query}";

describe("search", () => {
  it("refuses every bad template or query and makes nothing", async () => {
    const w = world();
    const bad = [
      ["http template", "http://search.example/?q={query}", "x"],
      ["no {query}", "https://search.example/", "x"],
      ["{query} in the host", "https://{query}.example/", "x"],
      ["a username", "https://u@search.example/?q={query}", "x"],
      ["a password", "https://u:p@search.example/?q={query}", "x"],
      ["a private host", "https://192.168.1.1/?q={query}", "x"],
      ["a loopback host", "https://127.0.0.1/?q={query}", "x"],
      ["localhost", "https://localhost/?q={query}", "x"],
      ["over 2048 chars", `${TEMPLATE}&p=${"a".repeat(2100)}`, "x"],
      ["a non-string template", 42, "x"],
      ["a non-string query", TEMPLATE, 7],
    ];
    for (const [label, template, query] of bad) {
      assert.deepEqual(await w.tabs.search("t1", template, query), REFUSED, label);
    }
    assert.equal(w.made.length, 0);
    assert.deepEqual(w.asked, []);
  });

  it("answers off to a bad tab id without making anything", async () => {
    const w = world();
    for (const id of ["", "a/b", 7, null]) {
      assert.deepEqual(await w.tabs.search(id, TEMPLATE, "x"), { ok: false, reason: "off" }, String(id));
    }
    assert.equal(w.made.length, 0);
  });

  it("loads the filled, percent-encoded URL through the one load", async () => {
    const w = world();
    const url = "https://search.example/?q=a%20b%26c%3Dd";
    assert.deepEqual(await w.tabs.search("t1", TEMPLATE, "a b&c=d"), { ok: true, url });
    assert.equal(w.made.length, 1);
    assert.deepEqual(w.made[0].webContents.loads, [url]);
  });

  it("keeps a javascript: query encoded inside the engine URL", async () => {
    const w = world();
    const url = "https://search.example/?q=javascript%3Aalert(1)";
    assert.deepEqual(await w.tabs.search("t1", TEMPLATE, "javascript:alert(1)"), { ok: true, url });
    assert.deepEqual(w.made[0].webContents.loads, [url]);
  });

  it("fills a query holding {query} in one pass", async () => {
    const w = world();
    const url = "https://search.example/?q=%7Bquery%7D&r=%7Bquery%7D";
    assert.deepEqual(await w.tabs.search("t1", "https://search.example/?q={query}&r={query}", "{query}"), { ok: true, url });
    assert.deepEqual(w.made[0].webContents.loads, [url]);
  });
});
