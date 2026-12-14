"use strict";
// The web tab's browsing history (ADR 0114 LS10–LS13, LS15): what a visit keeps, where the file
// lives, its caps and eviction, the debounced temp-then-rename write, and the corrupt-file read.

const { describe, it, afterEach } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { createBrowsingHistory, historyUrl, historyTitle, MAX_VISITS, MAX_BYTES, WRITE_DELAY_MS } = require("../desktop-browsing-history");
const { createFakeClock } = require("./support/fake-clock");
const { assertOwnerOnly } = require("./owner-only");

const DAY = 86_400_000;
const dirs = [];
const tempDir = () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "history-"));
  dirs.push(dir);
  return dir;
};
afterEach(() => { for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true }); });

function made({ dir = tempDir(), user = "u1", clock = createFakeClock(1_000 * DAY) } = {}) {
  const history = createBrowsingHistory({ dir, profile: "local", now: clock.now, timers: clock });
  history.setUser(user);
  return { history, dir, clock, file: path.join(dir, `local-${user}.json`) };
}

describe("historyUrl (LS10)", () => {
  const cases = [
    ["https://user:pw@example.com:8443/a/b?q=1#top", "https://example.com:8443/a/b"],
    ["http://192.168.1.1/admin", "http://192.168.1.1/admin"],
    ["https://Example.COM", "https://example.com/"],
    ["asap-preview://paaaaaaaaaaaaaaaaaaaaaaaaaa/index.html", null],
    ["app://osionos/", null],
    ["file:///etc/passwd", null],
    ["about:blank", null],
    [`https://example.com/${"a".repeat(5000)}`, null],
    [42, null],
  ];
  for (const [raw, kept] of cases) it(`${String(raw).slice(0, 60)} -> ${kept}`, () => assert.equal(historyUrl(raw), kept));
});

describe("historyTitle (LS11)", () => {
  it("drops control and bidi characters and keeps 200 characters", () => {
    assert.equal(historyTitle("a\u0000b‮c⁦d‏e\n"), "abcde");
    assert.equal(historyTitle("é".repeat(300)).length, 200);
    assert.equal(historyTitle(`${"x".repeat(199)}😀`), `${"x".repeat(199)}😀`);
    assert.equal(historyTitle(null), "");
  });
});

describe("createBrowsingHistory", () => {
  it("records a visit stripped of query and fragment, and its title later", () => {
    const { history } = made();
    const visit = history.visit("https://example.com/docs?token=secret#x");
    assert.deepEqual(visit, { url: "https://example.com/docs", title: "", frecency: 1_000 * DAY });
    assert.deepEqual(history.retitle("https://example.com/docs?other=1", "Docs‮"), { url: "https://example.com/docs", title: "Docs", frecency: 1_000 * DAY });
    assert.equal(history.retitle("https://never.example/", "x"), null);
    assert.equal(history.visit("app://osionos/"), null);
  });

  it("raises the frecency of a revisit by the launcher's own model", () => {
    const { history } = made();
    history.visit("https://example.com/");
    const again = history.visit("https://example.com/");
    assert.equal(again.frecency, 1_000 * DAY + Math.log(2) / (Math.LN2 / (30 * DAY)));
  });

  it("records nothing without a signed-in user", () => {
    const { history } = made();
    history.setUser(null);
    assert.equal(history.visit("https://example.com/"), null);
    assert.deepEqual(history.snapshot(), []);
    assert.throws(() => history.setUser("../escape"), /user id/u);
  });

  it("writes once per quiet spell, temp file then rename, owner-only (LS12)", async () => {
    const { history, clock, file, dir } = made();
    const renames = [];
    const rename = fs.promises.rename;
    fs.promises.rename = async (from, to) => { renames.push([path.basename(from), path.basename(to)]); return rename(from, to); };
    try {
      history.visit("https://a.example/");
      await clock.advance(WRITE_DELAY_MS / 2);
      history.visit("https://b.example/");
      await clock.advance(WRITE_DELAY_MS / 2);
      assert.equal(fs.existsSync(file), false);
      await clock.advance(WRITE_DELAY_MS);
      await history.flush();
    } finally {
      fs.promises.rename = rename;
    }
    assert.deepEqual(renames, [[`local-u1.json.tmp`, `local-u1.json`]]);
    assertOwnerOnly(file);
    const again = createBrowsingHistory({ dir, profile: "local", now: clock.now, timers: clock });
    again.setUser("u1");
    assert.deepEqual(again.snapshot().map((v) => v.url).sort(), ["https://a.example/", "https://b.example/"]);
  });

  it("keeps one file per user", async () => {
    const { history, dir } = made();
    history.visit("https://one.example/");
    await history.setUser("u2");
    history.visit("https://two.example/");
    await history.flush();
    assert.deepEqual(fs.readdirSync(dir).sort(), ["local-u1.json", "local-u2.json"]);
    await history.setUser("u1");
    assert.deepEqual(history.snapshot().map((v) => v.url), ["https://one.example/"]);
  });

  it("reads a corrupt or foreign file as empty", () => {
    for (const text of ["{nope", "[]", '{"visits":[{"url":"javascript:alert(1)","title":"x","frecency":1}]}', '{"visits":[{"url":"https://a.example/","title":"x","frecency":"soon"}]}']) {
      const dir = tempDir();
      fs.writeFileSync(path.join(dir, "local-u1.json"), text);
      const { history } = made({ dir });
      assert.deepEqual(history.snapshot(), [], text);
    }
  });

  it(`evicts the least frecent past ${MAX_VISITS} visits`, () => {
    const { history, clock } = made();
    const start = clock.now();
    let t = start;
    const at = createBrowsingHistory({ dir: tempDir(), profile: "local", now: () => t, timers: clock });
    at.setUser("u1");
    for (let i = 0; i <= MAX_VISITS; i += 1) { t = start + i; at.visit(`https://site${i}.example/`); }
    const kept = at.snapshot();
    assert.equal(kept.length, MAX_VISITS);
    assert.equal(kept.some((v) => v.url === "https://site0.example/"), false);
    assert.equal(history.snapshot().length, 0);
  });

  it(`writes at most ${MAX_BYTES} bytes, dropping the least frecent`, async () => {
    const { history, clock, file } = made();
    const start = clock.now();
    let t = start;
    const big = createBrowsingHistory({ dir: path.dirname(file), profile: "local", now: () => t, timers: clock });
    big.setUser("u1");
    for (let i = 0; i < MAX_VISITS; i += 1) {
      t = start + i;
      big.visit(`https://site${i}.example/${"p".repeat(1500)}`);
    }
    await big.flush();
    assert.ok(fs.statSync(file).size <= MAX_BYTES, `${fs.statSync(file).size}`);
    const kept = big.snapshot();
    assert.ok(kept.length < MAX_VISITS);
    assert.equal(kept.some((v) => v.url.startsWith(`https://site${MAX_VISITS - 1}.example/`)), true);
    assert.equal(kept.some((v) => v.url.startsWith("https://site0.example/")), false);
    assert.equal(history.snapshot().length, 0);
  });

  it("clear deletes the file and the snapshot, even with a write pending (LS15)", async () => {
    const { history, clock, file } = made();
    history.visit("https://a.example/");
    await history.flush();
    history.visit("https://b.example/");
    await history.clear();
    await clock.advance(WRITE_DELAY_MS * 2);
    assert.equal(fs.existsSync(file), false);
    assert.deepEqual(history.snapshot(), []);
  });

  it("forget deletes a signed-out user's file and leaves the others (LS15)", async () => {
    const { history, dir } = made();
    history.visit("https://a.example/");
    await history.setUser("u2");
    history.visit("https://b.example/");
    await history.flush();
    await history.forget("u1");
    assert.deepEqual(fs.readdirSync(dir), ["local-u2.json"]);
    await history.forget("u2");
    assert.deepEqual(fs.readdirSync(dir), []);
    assert.deepEqual(history.snapshot(), []);
  });
});
