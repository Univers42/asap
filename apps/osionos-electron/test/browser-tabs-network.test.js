"use strict";
// The web tab judges "the owner's own network" by one predicate everywhere (ADR 0111 BM1, BM2): a
// private name the owner opened gains it, a name a page opened never does.

const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const { fakeEvent } = require("./support/fake-browser");
const { world } = require("./support/browser-world");

const dns = { "nas.example": ["10.0.0.5"], "evil.example": ["10.0.0.6"], "example.com": ["93.184.216.34"] };
const resolveHost = async (host) => ({ endpoints: (dns[host] || []).map((address) => ({ address })) });
const decide = (ses, details) => new Promise((resolve) => ses.handlers.beforeRequest(details, resolve));
const fromPage = (url, page) => ({ url, resourceType: "xhr", frame: { url: page, top: { url: page } } });

describe("the owner-opened private name", () => {
  it("lets a page the owner opened reach its LAN and move there", async () => {
    const w = world({ resolveHost });
    assert.deepEqual(await w.tabs.open("t1", "http://nas.example/"), { ok: true, url: "http://nas.example/" });
    const wc = w.made[0].webContents;
    assert.deepEqual(await decide(w.ses, { url: "http://nas.example/", resourceType: "mainFrame", webContents: wc }), { cancel: false });
    assert.deepEqual(await decide(w.ses, fromPage("http://10.0.0.9/api", "http://nas.example/")), { cancel: false });
    const move = fakeEvent({ url: "http://192.168.1.1/", isMainFrame: true });
    wc.emit("will-navigate", move, move.url);
    assert.equal(move.prevented, false);
  });

  it("never adds a name a page opened, and reports its main frame blocked", async () => {
    const w = world({ resolveHost });
    await w.tabs.open("t1", "https://example.com/");
    const wc = w.made[0].webContents;
    wc.openHandler({ url: "http://evil.example/", referrer: { url: "https://example.com/" } });
    assert.equal(wc.loads.at(-1), "http://evil.example/");
    assert.deepEqual(await decide(w.ses, { url: "http://evil.example/", resourceType: "mainFrame", webContents: wc }), { cancel: true });
    assert.deepEqual(w.states().at(-1).problem, { kind: "blocked", detail: "private-address" });
    assert.deepEqual(await decide(w.ses, fromPage("http://10.0.0.9/api", "http://evil.example/")), { cancel: true });
  });

  it("does not add a public name the owner opened", async () => {
    const w = world({ resolveHost });
    await w.tabs.open("t1", "https://example.com/");
    assert.deepEqual(await decide(w.ses, fromPage("http://10.0.0.9/", "https://example.com/")), { cancel: true });
  });

  it("counts this machine's own prefix as its own network", async () => {
    const w = world({ resolveHost, networkInterfaces: () => ({ eth0: [{ cidr: "203.0.113.5/24" }] }) });
    await w.tabs.open("t1", "https://example.com/");
    assert.deepEqual(await decide(w.ses, fromPage("http://203.0.113.9/", "https://example.com/")), { cancel: true });
    assert.deepEqual(await decide(w.ses, fromPage("http://203.0.113.9/", "http://203.0.113.7/")), { cancel: false });
  });

  it("judges each redirect hop from the last one, so a public hop cannot bounce back to the LAN", async () => {
    const w = world({ resolveHost });
    await w.tabs.open("t1", "http://192.168.1.1/");
    const wc = w.made[0].webContents;
    const hop = fakeEvent({ url: "https://hop.example/", isMainFrame: true });
    wc.emit("will-redirect", hop, hop.url);
    const back = fakeEvent({ url: "http://192.168.1.2/", isMainFrame: true });
    wc.emit("will-redirect", back, back.url);
    assert.deepEqual([hop.prevented, back.prevented], [false, true]);
  });
});

describe("the refusal the tab reports", () => {
  it("names a mistyped address a failed lookup, not the LAN, and drops the last page's title", async () => {
    const typo = async (host) => { if (host.endsWith(".invalid")) throw new Error("ERR_NAME_NOT_RESOLVED"); return resolveHost(host); };
    const w = world({ resolveHost: typo });
    await w.tabs.open("t1", "https://example.com/");
    const wc = w.made[0].webContents;
    wc.title = "local /after-trap";
    wc.emit("page-title-updated", {}, wc.title);
    wc.commits = false;
    assert.deepEqual(await w.tabs.open("t1", "http://no-such-host-zz9.invalid/"), { ok: true, url: "http://no-such-host-zz9.invalid/" });
    assert.deepEqual(await decide(w.ses, { url: "http://no-such-host-zz9.invalid/", resourceType: "mainFrame", webContents: wc }), { cancel: true });
    const last = w.states().at(-1);
    assert.deepEqual([last.problem, last.title], [{ kind: "failed", detail: "ERR_NAME_NOT_RESOLVED", code: -105, retryable: false }, ""]);
    assert.equal("asked" in last, false, "the page is not told the address main keeps");
    // No method was seen, so Reload stays the page before; a GET's lost name is asked again itself.
    w.tabs.act("t1", "reload");
    assert.deepEqual([wc.reloads, wc.loads.length], [1, 2]);
    await decide(w.ses, { url: "http://no-such-host-zz9.invalid/", resourceType: "mainFrame", method: "GET", webContents: wc });
    assert.equal(w.states().at(-1).problem.retryable, true);
    w.tabs.act("t1", "reload");
    assert.deepEqual([wc.reloads, wc.loads.at(-1)], [1, "http://no-such-host-zz9.invalid/"]);
    wc.emit("did-start-loading");
    w.tabs.act("t1", "reload");
    assert.equal(wc.reloads, 2, "a new load forgets the address the filter kept");
  });

  it("drops the last page's title when it blocks a private address", async () => {
    const w = world({ resolveHost });
    await w.tabs.open("t1", "https://example.com/");
    const wc = w.made[0].webContents;
    wc.title = "Example";
    wc.emit("page-title-updated", {}, wc.title);
    await decide(w.ses, { url: "http://evil.example/", resourceType: "mainFrame", webContents: wc });
    const last = w.states().at(-1);
    assert.deepEqual([last.problem, last.title], [{ kind: "blocked", detail: "private-address" }, ""]);
  });
});

describe("the address the tab reports", () => {
  it("is the committed page's, never a pending or stopped one", async () => {
    const w = world();
    await w.tabs.open("t1", "https://example.com/");
    const wc = w.made[0].webContents;
    wc.commits = false;
    await w.tabs.open("t1", "https://pending.example/");
    assert.equal(w.states().at(-1).url, "https://example.com/");
    wc.emit("did-stop-loading");
    assert.equal(w.states().at(-1).url, "https://example.com/");
    w.opened.length = 0;
    w.tabs.act("t1", "external");
    assert.deepEqual(w.opened, ["https://example.com/"]);
  });

  it("is the committed page's on a refused download", async () => {
    const w = world();
    await w.tabs.open("t1", "https://example.com/");
    const wc = w.made[0].webContents;
    wc.commits = false;
    await w.tabs.open("t1", "https://files.example/setup.exe");
    w.ses.events["will-download"](fakeEvent(), {}, wc);
    const last = w.states().at(-1);
    assert.deepEqual([last.url, last.problem], ["https://example.com/", { kind: "blocked", detail: "download" }]);
  });
});
