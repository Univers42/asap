"use strict";
// The visits one web tab's view records into the browsing history (ADR 0114 LS10), against a fake
// webContents.

const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const { guarded } = require("./support/guarded-view");

describe("the visits a view records (ADR 0114 LS10)", () => {
  function recording() {
    const calls = [];
    const history = { visit: (url) => calls.push(["visit", url]), retitle: (url, title) => calls.push(["retitle", url, title]) };
    return { ...guarded({ history }), calls };
  }
  const commit = (wc, url, code = 200) => { wc.url = url; wc.emit("did-navigate", {}, url, code); };

  it("records a committed top-frame load by scheme, host and path, then its title", () => {
    const { wc, calls } = recording();
    commit(wc, "https://user:pw@example.com:8080/a?q=secret#top");
    wc.title = "A";
    wc.emit("page-title-updated", {}, "A");
    assert.deepEqual(calls, [["visit", "https://example.com:8080/a"], ["retitle", "https://example.com:8080/a", "A"]]);
  });

  it("skips an answer of 400 or more, and a title after it labels nothing", () => {
    const { wc, calls } = recording();
    commit(wc, "https://example.com/missing", 404);
    wc.emit("page-title-updated", {}, "Not found");
    wc.url = "https://example.com/missing#more";
    wc.emit("did-navigate-in-page", {}, wc.url, true);
    assert.deepEqual(calls, []);
  });

  it("skips a preview, an app page and a load that failed", () => {
    const { wc, calls } = recording();
    commit(wc, "asap-preview://token/index.html");
    commit(wc, "app://osionos/");
    wc.emit("did-fail-load", {}, -105, "NAME_NOT_RESOLVED", "https://nowhere.example/", true);
    wc.emit("page-title-updated", {}, "Error");
    assert.deepEqual(calls, []);
  });

  it("records an in-page move to a new path once, and ignores a fragment or a subframe", () => {
    const { wc, calls } = recording();
    commit(wc, "https://example.com/a");
    wc.url = "https://example.com/a#part";
    wc.emit("did-navigate-in-page", {}, wc.url, true);
    wc.url = "https://example.com/b";
    wc.emit("did-navigate-in-page", {}, wc.url, false);
    wc.emit("did-navigate-in-page", {}, wc.url, true);
    assert.deepEqual(calls, [["visit", "https://example.com/a"], ["visit", "https://example.com/b"]]);
  });

  it("records nothing without a history", () => {
    const { wc, seen } = guarded();
    commit(wc, "https://example.com/");
    assert.deepEqual(seen.patches, [{ url: "https://example.com/" }]);
  });
});
