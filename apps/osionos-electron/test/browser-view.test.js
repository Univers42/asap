"use strict";
// The guards one web tab's view carries (ADR 0111 BD1, BD2, BD11, BM2, BD15's certificate half),
// against a fake webContents.

const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const { guardView, moveAllowed, chordOf } = require("../desktop-browser-view");
const { isOwnNetworkHost } = require("../desktop-browser-url");
const { fakeContents, fakeEvent } = require("./support/fake-browser");

function guarded({ from = "https://example.com/", shown = false, platform = "linux", isOwnNetwork = isOwnNetworkHost, history = null } = {}) {
  const wc = fakeContents();
  const main = fakeContents();
  const seen = { loads: [], patches: [], chords: [], crashes: 0, chain: [] };
  guardView(wc, {
    chainUrl: () => from,
    isOwnNetwork,
    advanceChain: (url) => seen.chain.push(url),
    load: (url) => { seen.loads.push(url); return true; },
    report: (patch) => seen.patches.push(patch),
    isShown: () => shown,
    mainContents: () => main,
    onChord: (chord) => seen.chords.push(chord),
    onCrash: () => { seen.crashes += 1; },
    platform,
    history,
  });
  return { wc, main, seen };
}

const navigate = (wc, name, url, isMainFrame = true) => {
  const event = fakeEvent({ url, isMainFrame });
  wc.emit(name, event, url);
  return event.prevented;
};
const lastProblem = (seen) => seen.patches.filter((p) => "problem" in p).at(-1).problem;

describe("moveAllowed (BM2)", () => {
  const cases = [
    ["https://example.com/", "https://other.example/", true],
    ["https://example.com/", "http://192.168.1.1/", false],
    ["https://example.com/", "http://router.lan/", false],
    ["https://example.com/", "http://[::1]:8080/", false],
    ["http://192.168.1.1/", "http://10.0.0.2/", true],
    ["http://nas.local/", "https://example.com/", true],
    ["https://example.com/", "app://osionos/index.html", false],
    ["https://example.com/", "file:///etc/passwd", false],
    ["https://example.com/", "javascript:alert(1)", false],
  ];
  for (const [from, to, expected] of cases) {
    it(`${from} -> ${to} is ${expected ? "allowed" : "refused"}`, () => assert.equal(moveAllowed(from, to, isOwnNetworkHost), expected));
  }

  it("judges both ends by the predicate it is given", () => {
    const owned = (host) => host === "nas.example" || isOwnNetworkHost(host);
    assert.equal(moveAllowed("http://nas.example/", "http://192.168.1.1/", owned), true);
    assert.equal(moveAllowed("https://example.com/", "http://nas.example/", owned), false);
    assert.equal(moveAllowed("http://nas.example/", "http://192.168.1.1/", isOwnNetworkHost), false);
  });
});

describe("guardView", () => {
  it("never opens a window; an allowed window.open loads in the same view (BD1)", () => {
    const { wc, seen } = guarded();
    assert.deepEqual(wc.openHandler({ url: "https://other.example/" }), { action: "deny" });
    assert.deepEqual(wc.openHandler({ url: "app://osionos/machine" }), { action: "deny" });
    assert.deepEqual(wc.openHandler({ url: "http://10.0.0.1/" }), { action: "deny" });
    assert.deepEqual(seen.loads, ["https://other.example/"]);
  });

  it("refuses app pages and non-http(s) on every navigation event (BD2)", () => {
    const { wc, seen } = guarded();
    for (const name of ["will-navigate", "will-redirect", "will-frame-navigate"]) {
      assert.equal(navigate(wc, name, "app://osionos/index.html"), true, name);
      assert.equal(navigate(wc, name, "file:///etc/passwd"), true, name);
      assert.equal(navigate(wc, name, "https://other.example/"), false, name);
    }
    assert.deepEqual(seen.patches.find((p) => p.problem).problem, { kind: "blocked", detail: "scheme" });
  });

  it("lets a subframe load web pages and inert documents but no app page (BD2)", () => {
    const { wc } = guarded();
    for (const url of ["https://ads.example/", "about:blank", "about:srcdoc", "data:text/html,hi", "blob:https://example.com/1"]) {
      assert.equal(navigate(wc, "will-frame-navigate", url, false), false, url);
    }
    for (const url of ["app://osionos/index.html", "app://terminal/index.html", "file:///etc/passwd"]) {
      assert.equal(navigate(wc, "will-frame-navigate", url, false), true, url);
      assert.equal(navigate(wc, "will-redirect", url, false), true, url);
    }
  });

  it("drops the last page's title when it refuses a main-frame move", () => {
    const { wc, seen } = guarded();
    navigate(wc, "will-navigate", "http://192.168.1.1/admin");
    navigate(wc, "will-redirect", "javascript:alert(1)");
    const refusals = seen.patches.filter((p) => "problem" in p);
    assert.deepEqual(refusals.map((p) => p.title), ["", ""]);
  });

  it("refuses a public page moving the main frame to the owner's network (BM2)", () => {
    const { wc, seen } = guarded();
    assert.equal(navigate(wc, "will-navigate", "http://192.168.1.1/admin"), true);
    assert.equal(navigate(wc, "will-redirect", "http://router.lan/"), true);
    assert.deepEqual(lastProblem(seen), { kind: "blocked", detail: "private-address" });
    const fromLan = guarded({ from: "http://192.168.1.1/" });
    assert.equal(navigate(fromLan.wc, "will-navigate", "http://192.168.1.2/"), false);
  });

  it("judges navigation by the tab's own-network predicate, not the literal alone (BM2)", () => {
    const fromOwned = guarded({ from: "http://nas.example/", isOwnNetwork: (host) => host === "nas.example" || isOwnNetworkHost(host) });
    assert.equal(navigate(fromOwned.wc, "will-navigate", "http://192.168.1.1/"), false);
    const toOwned = guarded({ isOwnNetwork: (host) => host === "nas.example" || isOwnNetworkHost(host) });
    assert.equal(navigate(toOwned.wc, "will-navigate", "http://nas.example/"), true);
  });

  it("judges a navigation from the frame that started it, not the tab's last address (BM2)", () => {
    const lan = guarded({ from: "http://192.168.1.1/" });
    const fromPublic = fakeEvent({ url: "http://192.168.1.1/admin", isMainFrame: true, initiator: { url: "https://evil.example/" } });
    lan.wc.emit("will-navigate", fromPublic, fromPublic.url);
    assert.equal(fromPublic.prevented, true);
    const fromLan = fakeEvent({ url: "http://192.168.1.2/", isMainFrame: true, initiator: { url: "http://192.168.1.1/" } });
    lan.wc.emit("will-frame-navigate", fromLan);
    assert.equal(fromLan.prevented, false);
    const gone = fakeEvent({ url: "http://192.168.1.2/", isMainFrame: true, initiator: { get url() { throw new Error("destroyed"); } } });
    lan.wc.emit("will-navigate", gone, gone.url);
    assert.equal(gone.prevented, true);
    const typed = fakeEvent({ url: "http://192.168.1.2/", isMainFrame: true, initiator: null });
    lan.wc.emit("will-navigate", typed, typed.url);
    assert.equal(typed.prevented, false);
  });

  it("moves the chain along an allowed main-frame redirect, never a refused or subframe one (BM2)", () => {
    const { wc, seen } = guarded();
    navigate(wc, "will-redirect", "https://hop.example/");
    navigate(wc, "will-redirect", "http://192.168.1.1/");
    navigate(wc, "will-redirect", "https://ads.example/", false);
    assert.deepEqual(seen.chain, ["https://hop.example/"]);
  });

  it("judges window.open from the opener's address, and no referrer as public (BM2)", () => {
    const { wc, seen } = guarded({ from: "http://192.168.1.1/" });
    wc.openHandler({ url: "http://192.168.1.2/", referrer: { url: "https://evil.example/" } });
    wc.openHandler({ url: "http://192.168.1.3/", referrer: { url: "", policy: "no-referrer" } });
    wc.openHandler({ url: "http://192.168.1.4/" });
    wc.openHandler({ url: "http://192.168.1.5/", referrer: { url: "http://192.168.1.1/" } });
    assert.deepEqual(seen.loads, ["http://192.168.1.5/"]);
  });

  it("refuses every certificate error and says so (BD15)", () => {
    const { wc, seen } = guarded();
    const event = fakeEvent();
    const answers = [];
    wc.emit("certificate-error", event, "https://bad.example/", "net::ERR_CERT_DATE_INVALID", {}, (trust) => answers.push(trust));
    assert.equal(event.prevented, true);
    assert.deepEqual(answers, [false]);
    assert.deepEqual(lastProblem(seen), { kind: "certificate", detail: "net::ERR_CERT_DATE_INVALID" });
  });

  it("refuses a webview tag", () => {
    const { wc } = guarded();
    const event = fakeEvent();
    wc.emit("will-attach-webview", event);
    assert.equal(event.prevented, true);
  });

  it("hands the keyboard back when a hidden view takes focus (BD11)", () => {
    const hidden = guarded({ shown: false });
    hidden.wc.emit("focus");
    assert.equal(hidden.main.focused, true);
    const shown = guarded({ shown: true });
    shown.wc.emit("focus");
    assert.equal(shown.main.focused, false);
  });

  it("sends the app's chords to the app and swallows them (BD11)", () => {
    const { wc, main, seen } = guarded();
    const keys = [["KeyL", "address"], ["KeyK", "launcher"], ["KeyW", "close-tab"]];
    for (const [code, chord] of keys) {
      const event = fakeEvent();
      wc.emit("before-input-event", event, { type: "keyDown", code, control: true, meta: false, alt: false, shift: false });
      assert.equal(event.prevented, true, code);
      assert.equal(seen.chords.at(-1), chord);
    }
    assert.equal(main.focused, true);
    const typed = fakeEvent();
    wc.emit("before-input-event", typed, { type: "keyDown", code: "KeyL", control: false, meta: false, alt: false, shift: false });
    assert.equal(typed.prevented, false);
    assert.equal(seen.chords.length, 3);
  });

  it("reads the chord modifier per platform and refuses alt, shift and key-up", () => {
    const key = (fields) => ({ type: "keyDown", code: "KeyK", control: false, meta: false, alt: false, shift: false, ...fields });
    assert.equal(chordOf(key({ meta: true }), "darwin"), "launcher");
    assert.equal(chordOf(key({ control: true }), "darwin"), null);
    assert.equal(chordOf(key({ meta: true }), "win32"), null);
    assert.equal(chordOf(key({ control: true, shift: true }), "linux"), null);
    assert.equal(chordOf(key({ control: true, alt: true }), "linux"), null);
    assert.equal(chordOf(key({ control: true, type: "keyUp" }), "linux"), null);
    assert.equal(chordOf(key({ control: true, code: "KeyQ" }), "linux"), null);
  });

  it("reports a main-frame load failure but not an abort or a subframe's (did-fail-load)", () => {
    const { wc, seen } = guarded();
    wc.emit("did-fail-load", {}, -3, "ERR_ABORTED", "https://example.com/", true);
    wc.emit("did-fail-load", {}, -105, "ERR_NAME_NOT_RESOLVED", "https://ads.example/", false);
    assert.equal(seen.patches.some((p) => p.problem), false);
    wc.emit("did-fail-load", {}, -105, "ERR_NAME_NOT_RESOLVED", "https://nowhere.example/", true);
    assert.deepEqual(lastProblem(seen), { kind: "failed", detail: "ERR_NAME_NOT_RESOLVED" });
  });

  it("keeps a refused certificate named as one when the load then fails, and drops the last page's title", () => {
    const { wc, seen } = guarded();
    wc.emit("did-fail-load", {}, -202, "ERR_CERT_AUTHORITY_INVALID", "https://self-signed.example/", true);
    assert.deepEqual(lastProblem(seen), { kind: "certificate", detail: "ERR_CERT_AUTHORITY_INVALID" });
    assert.equal(seen.patches.at(-1).title, "");
  });

  it("reports a crash and asks the owner to hide the view", () => {
    const { wc, seen } = guarded();
    wc.emit("render-process-gone", {}, { reason: "crashed" });
    assert.deepEqual(lastProblem(seen), { kind: "crashed", detail: "crashed" });
    assert.equal(seen.crashes, 1);
  });

  it("reports loading, title and the committed address", () => {
    const { wc, seen } = guarded();
    wc.emit("did-start-loading");
    wc.url = "https://example.com/next";
    wc.emit("did-navigate", {}, wc.url);
    wc.title = "Next";
    wc.emit("page-title-updated", {}, "Next");
    wc.emit("did-stop-loading");
    assert.deepEqual(seen.patches, [
      { loading: true, problem: null },
      { url: "https://example.com/next" },
      { title: "Next" },
      { loading: false, url: "https://example.com/next" },
    ]);
  });
});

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

describe("the device and leave prompts a page can raise (BM7, BM8)", () => {
  it("picks no bluetooth device for a page", () => {
    const { wc } = guarded();
    const event = fakeEvent();
    const picked = [];
    wc.emit("select-bluetooth-device", event, [{ deviceId: "a1" }], (id) => picked.push(id));
    assert.equal(event.prevented, true);
    assert.deepEqual(picked, [""]);
  });

  it("never lets a page hold the tab open with a leave prompt", () => {
    const { wc } = guarded();
    const event = fakeEvent();
    wc.emit("will-prevent-unload", event);
    assert.equal(event.prevented, true);
  });

  it("keeps WebRTC off the direct UDP path, so a page cannot learn the LAN address", () => {
    const { wc } = guarded();
    assert.equal(wc.webrtcPolicy, "disable_non_proxied_udp");
  });

  it("does not overwrite the private-address refusal with the cancel's own failure", () => {
    const { wc, seen } = guarded();
    wc.emit("did-fail-load", {}, -20, "ERR_BLOCKED_BY_CLIENT", "http://10.0.0.5/", true);
    assert.deepEqual(seen.patches, []);
  });
});
