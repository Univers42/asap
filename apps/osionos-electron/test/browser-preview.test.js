"use strict";
// The preview token registry (ADR 0112 LP6, LP8, LP9, LP13): the token grammar, its lifetime and its
// binding to one web tab, against a manual clock.

const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const { createPreviewRegistry, tokenOf, sameToken, PREVIEW_SCHEME } = require("../desktop-browser-preview");
const { createOwnNetwork } = require("../desktop-browser-network");
const { createFakeClock } = require("./support/fake-clock");

const TOKEN = `p${"a".repeat(26)}`;

function registry() {
  const clock = createFakeClock(1000);
  const cleared = [];
  const previews = createPreviewRegistry({ now: clock.now, timers: clock, clearOrigin: (origin) => cleared.push(origin) });
  return { clock, cleared, previews };
}

describe("the preview scheme (LP6)", () => {
  it("is asap-preview", () => {
    assert.equal(PREVIEW_SCHEME, "asap-preview");
  });
});

describe("tokenOf (LP8 grammar)", () => {
  it("reads p plus 26 lowercase base32 characters, with or without a path", () => {
    assert.equal(tokenOf(`asap-preview://${TOKEN}/a.html`), TOKEN);
    assert.equal(tokenOf(`asap-preview://${TOKEN}/sub/a%20b.pdf`), TOKEN);
    assert.equal(tokenOf(`asap-preview://${TOKEN}`), TOKEN);
  });

  it("refuses every other shape", () => {
    for (const url of [
      `asap-preview://${TOKEN}/a.html?x=1`, `asap-preview://${TOKEN}/a.html#top`, `asap-preview://u@${TOKEN}/a.html`,
      `asap-preview://${TOKEN.toUpperCase()}/a.html`, `asap-preview://p${"a".repeat(25)}/a.html`, `asap-preview://p${"a".repeat(27)}/a.html`,
      `asap-preview://q${"a".repeat(26)}/a.html`, `asap-preview://p${"a".repeat(25)}1/a.html`, `asap-preview://${TOKEN}:80/a.html`,
      `https://${TOKEN}/a.html`, "asap-preview:", "", null, 7,
    ]) assert.equal(tokenOf(url), null, String(url));
  });

  it("sameToken holds only for two preview URLs of one token", () => {
    assert.equal(sameToken(`asap-preview://${TOKEN}/a.html`, `asap-preview://${TOKEN}/b/c.css`), true);
    assert.equal(sameToken(`asap-preview://${TOKEN}/a.html`, `asap-preview://p${"b".repeat(26)}/a.html`), false);
    assert.equal(sameToken(`https://${TOKEN}/a.html`, `https://${TOKEN}/a.html`), false);
    assert.equal(sameToken(null, null), false);
  });

  it("sameToken compares a page's loads without their query or fragment, never their authority (FR15)", () => {
    assert.equal(sameToken(`asap-preview://${TOKEN}/a.html#top`, `asap-preview://${TOKEN}/f.woff2?v=3`), true);
    assert.equal(sameToken(`asap-preview://${TOKEN}?q`, `asap-preview://${TOKEN}/a.css?v=2#x`), true);
    assert.equal(sameToken(`asap-preview://${TOKEN}/a.html`, `asap-preview://u@${TOKEN}/a.html?x`), false);
    assert.equal(sameToken(`asap-preview://${TOKEN}/a.html`, `asap-preview://${TOKEN}:80/a.html?x`), false);
    assert.equal(sameToken(`asap-preview://${TOKEN}/a.html`, `asap-preview://p${"b".repeat(26)}/a.html?${TOKEN}`), false);
    assert.equal(tokenOf(`asap-preview://${TOKEN}/a.html?x=1`), null, "tokenOf stays strict (LP13)");
  });
});

describe("createPreviewRegistry (LP8, LP9)", () => {
  it("mints a URL of the grammar for the file's name, its segment encoded", () => {
    const { previews } = registry();
    const url = previews.mint("/home/o/site", "my page#1.html");
    const token = tokenOf(url);
    assert.match(token, /^p[a-z2-7]{26}$/u);
    assert.equal(url, `asap-preview://${token}/my%20page%231.html`);
    assert.equal(previews.folderOf(token), "/home/o/site");
  });

  it("draws 128 random bits from crypto.randomBytes", () => {
    const asked = [];
    const previews = createPreviewRegistry({ randomBytes: (n) => { asked.push(n); return Buffer.alloc(n, 0xff); } });
    assert.equal(tokenOf(previews.mint("/f", "a.html")), `p${"7".repeat(25)}4`);
    assert.deepEqual(asked, [16]);
  });

  it("never mints a host the own-network predicate takes (10 000 tokens)", () => {
    const { isOwnNetwork } = createOwnNetwork({ resolveHost: async () => ({ endpoints: [] }), networkInterfaces: () => ({}) });
    const previews = createPreviewRegistry({ randomBytes: crypto.randomBytes });
    for (let i = 0; i < 10000; i += 1) {
      const url = previews.mint("/f", "a.html");
      assert.equal(isOwnNetwork(new URL(url).hostname), false, url);
    }
  });

  it("ends an unbound token 60 s after it is minted and clears its origin", async () => {
    const { clock, cleared, previews } = registry();
    const url = previews.mint("/f", "a.html");
    await clock.advance(59_999);
    assert.equal(previews.folderOf(tokenOf(url)), "/f");
    await clock.advance(1);
    assert.equal(previews.folderOf(tokenOf(url)), null);
    assert.deepEqual(cleared, [`asap-preview://${tokenOf(url)}`]);
    assert.equal(previews.claim(url, "t1"), false);
  });

  it("binds a token to the first tab that claims it, for good", async () => {
    const { clock, previews } = registry();
    const url = previews.mint("/f", "a.html");
    assert.equal(previews.claim(url, "t1"), true);
    assert.equal(previews.claim(url, "t2"), false);
    assert.equal(previews.claim(url, "t1"), true);
    assert.equal(previews.isBoundTo(url, "t1"), true);
    assert.equal(previews.isBoundTo(url, "t2"), false);
    await clock.advance(10 * 60_000);
    assert.equal(previews.isBoundTo(url, "t1"), true);
    assert.equal(clock.pending(), 0);
  });

  it("ends a bound token when its tab closes, and every token at quit", () => {
    const { cleared, previews } = registry();
    const a = previews.mint("/f", "a.html");
    const b = previews.mint("/f", "b.html");
    const c = previews.mint("/g", "c.pdf");
    previews.claim(a, "t1");
    previews.claim(b, "t2");
    previews.releaseTab("t1");
    assert.equal(previews.folderOf(tokenOf(a)), null);
    assert.equal(previews.isBoundTo(b, "t2"), true);
    assert.deepEqual(cleared, [`asap-preview://${tokenOf(a)}`]);
    previews.killAll();
    assert.equal(previews.folderOf(tokenOf(b)), null);
    assert.equal(previews.folderOf(tokenOf(c)), null);
    assert.equal(cleared.length, 3);
  });

  it("keeps at most 64 live, the oldest unbound going first", () => {
    const { previews } = registry();
    const urls = Array.from({ length: 64 }, (_, i) => previews.mint("/f", `${i}.html`));
    previews.claim(urls[0], "t0");
    const extra = previews.mint("/f", "x.html");
    assert.equal(previews.folderOf(tokenOf(urls[0])), "/f", "the bound one stays");
    assert.equal(previews.folderOf(tokenOf(urls[1])), null, "the oldest unbound goes");
    assert.equal(previews.folderOf(tokenOf(extra)), "/f");
    assert.equal(previews.size(), 64);
  });

  it("names why a tab cannot open a URL (LP13)", () => {
    const { previews } = registry();
    const url = previews.mint("/f", "a.html");
    assert.equal(previews.refusalFor(url, "t1"), null);
    previews.claim(url, "t1");
    assert.equal(previews.refusalFor(url, "t1"), null);
    assert.equal(previews.refusalFor(url, "t2"), "refused-scheme");
    assert.equal(previews.refusalFor(`asap-preview://${TOKEN}/a.html`, "t1"), "ended");
    assert.equal(previews.refusalFor("https://example.com/", "t1"), "refused-scheme");
    assert.equal(previews.refusalFor(`${url}?x`, "t1"), "refused-scheme");
  });
});
