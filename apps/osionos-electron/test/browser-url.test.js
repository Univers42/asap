"use strict";
// Tests for desktop-browser-url.js: the web tab's address, scheme, private-address and search-
// template rules (ADR 0111; contract "Address rules"), driven by the fixture the page shares.
const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const urls = require("../desktop-browser-url");

const FIXTURE = path.join(__dirname, "fixtures", "browser-url-cases.json");
const APP_COPY = path.join(__dirname, "..", "..", "osionos", "app", "src", "shared", "lib", "webTab", "browser-url-cases.json");
const CASES = JSON.parse(fs.readFileSync(FIXTURE, "utf8"));

describe("normalizeBrowserUrl", () => {
  it("answers every fixture row", () => {
    assert.ok(CASES.length >= 40, `${CASES.length} rows`);
    for (const { input, expect } of CASES) assert.equal(urls.normalizeBrowserUrl(input), expect, JSON.stringify(input.slice(0, 60)));
  });

  it("the fixture covers the Caveat case and both outcomes", () => {
    assert.ok(CASES.some((row) => row.input === "notes.md" && row.expect === "https://notes.md/"));
    assert.ok(CASES.some((row) => row.expect === null) && CASES.some((row) => row.expect !== null));
  });

  it("the page's copy of the fixture is byte-identical", (t) => {
    if (!fs.existsSync(APP_COPY)) { t.skip(`no app copy at ${path.relative(path.join(__dirname, ".."), APP_COPY)} in this checkout`); return; }
    assert.ok(fs.readFileSync(APP_COPY).equals(fs.readFileSync(FIXTURE)));
  });

  it("names why an address is refused", () => {
    assert.deepEqual(urls.readAddress("javascript:alert(1)"), { reason: "refused-scheme" });
    assert.deepEqual(urls.readAddress("hello world"), { reason: "not-an-address" });
    assert.deepEqual(urls.readAddress(`https://example.com/${"a".repeat(2048)}`), { reason: "too-long" });
    assert.deepEqual(urls.readAddress(42), { reason: "not-an-address" });
    assert.deepEqual(urls.readAddress("example.com"), { url: "https://example.com/" });
  });

  it("keeps a URL exactly at the limit and refuses one past it", () => {
    const base = "https://example.com/";
    assert.equal(urls.normalizeBrowserUrl(base + "a".repeat(2048 - base.length)).length, 2048);
    assert.equal(urls.normalizeBrowserUrl(base + "a".repeat(2049 - base.length)), null);
  });
});

describe("isBrowsableUrl", () => {
  it("BD3: http and https with a host and no credentials, at most 2048 characters", () => {
    for (const ok of ["https://example.com/", "http://10.0.0.1:8080/x", new URL("https://example.com/")]) assert.equal(urls.isBrowsableUrl(ok), true, String(ok));
    const refused = ["file:///etc/passwd", "javascript:alert(1)", "app://osionos/", "data:text/html,x", "about:blank", "ftp://example.com/",
      "https://u@example.com/", "https://u:p@example.com/", "https://:p@example.com/", "http://", "not a url", "", null, undefined, 42, {}, `https://example.com/${"a".repeat(2048)}`];
    for (const bad of refused) assert.equal(urls.isBrowsableUrl(bad), false, String(bad).slice(0, 60));
  });
});

describe("isPrivateAddress", () => {
  it("BM1/BM2: loopback, private, shared, link-local and this-network ranges, read the way Chromium reads them", () => {
    const priv = ["127.0.0.1", "127.255.255.254", "10.1.2.3", "172.16.0.1", "172.31.255.255", "192.168.0.10", "100.64.0.1", "100.127.255.255",
      "169.254.169.254", "0.0.0.0", "0.1.2.3", "2130706433", "0x7f.1", "0177.0.0.1", "127.1", "localhost", "LOCALHOST.", "app.localhost",
      "::", "::1", "[::1]", "fc00::1", "fd12:3456::1", "fe80::1", "febf::1", "::ffff:127.0.0.1", "[::ffff:10.0.0.1]", "::ffff:7f00:1",
      "::ffff:192.168.1.1", "::ffff:169.254.169.254", "64:ff9b::10.0.0.1"];
    for (const host of priv) assert.equal(urls.isPrivateAddress(host), true, host);
  });

  it("BM1/BM2: public addresses and names are not private", () => {
    const pub = ["8.8.8.8", "172.15.255.255", "172.32.0.1", "192.169.0.1", "100.63.255.255", "100.128.0.1", "169.255.0.1", "1.1.1.1",
      "example.com", "localhost.example.com", "2606:4700::1111", "fec0::1", "::2", "::ffff:8.8.8.8", "64:ff9b::8.8.8.8", "", null, 42, "a b"];
    for (const host of pub) assert.equal(urls.isPrivateAddress(host), false, String(host));
  });
});

describe("search templates", () => {
  it("BD7: https only, {query} present and never in the host, no credentials, not private, at most 2048", () => {
    assert.equal(urls.isSearchTemplate("https://duckduckgo.com/?q={query}"), true);
    assert.equal(urls.isSearchTemplate("https://example.com/search/{query}?again={query}"), true);
    const refused = ["http://example.com/?q={query}", "https://example.com/?q=", "https://{query}.example.com/", "https://example.com{query}/",
      "https://u:p@example.com/?q={query}", "https://u@example.com/?q={query}", "https://127.0.0.1/?q={query}", "https://localhost/?q={query}",
      "https://192.168.1.1/?q={query}", "https://[::1]/?q={query}", "javascript:{query}", `https://example.com/?q={query}${"a".repeat(2048)}`,
      "https://exa mple.com/?q={query}", null, 42];
    for (const bad of refused) assert.equal(urls.isSearchTemplate(bad), false, String(bad).slice(0, 60));
  });

  it("BD7: fills every {query} once with the percent-encoded query", () => {
    assert.equal(urls.fillSearchTemplate("https://duckduckgo.com/?q={query}", "a b&c=d"), "https://duckduckgo.com/?q=a%20b%26c%3Dd");
    assert.equal(urls.fillSearchTemplate("https://e.com/{query}/{query}", "x"), "https://e.com/x/x");
    assert.equal(urls.fillSearchTemplate("https://e.com/?q={query}", "{query}"), "https://e.com/?q=%7Bquery%7D");
    assert.equal(urls.fillSearchTemplate("https://e.com/?q={query}", "@evil.com/"), "https://e.com/?q=%40evil.com%2F");
  });

  it("BD7: refuses a bad template, a non-string query, or a filled URL past the limit", () => {
    assert.equal(urls.fillSearchTemplate("http://e.com/?q={query}", "x"), null);
    assert.equal(urls.fillSearchTemplate("https://e.com/?q={query}", 7), null);
    assert.equal(urls.fillSearchTemplate("https://e.com/?q={query}", "a".repeat(2048)), null);
  });
});

describe("isOwnNetworkHost", () => {
  it("is a private literal or a name no public registry hands out (BM1, BM2)", () => {
    for (const host of ["192.168.1.1", "[::1]", "localhost", "nas.lan", "printer.local", "box.home.arpa", "git.internal", "NAS.LAN"]) {
      assert.equal(urls.isOwnNetworkHost(host), true, host);
    }
    for (const host of ["example.com", "8.8.8.8", "lan.example.com", "local", "", null]) {
      assert.equal(urls.isOwnNetworkHost(host), false, String(host));
    }
  });
});
