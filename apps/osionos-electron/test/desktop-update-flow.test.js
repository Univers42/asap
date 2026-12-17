"use strict";
// The updater's check → confirm → verify → install order, with GitHub, the box and the installers
// replaced; and the IPC refusing every sender but the app's top frame (rulings UP1–UP3, UP9).
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const crypto = require("node:crypto");
const { createUpdater, trustedDigest, FEED_URL } = require("../desktop-update");
const { registerUpdateIpc, quitThen, REFUSED } = require("../desktop-update-ipc");
const { senderAllowed } = require("../desktop-guards");
const { signedDigests } = require("../desktop-update-attestation");

const sha = (data) => crypto.createHash("sha256").update(data).digest("hex");
const DEB = "osionos-desktop_0.6.106_amd64.deb";
const PAYLOAD = Buffer.from("the 0.6.106 package");
const SUMS = `${sha(PAYLOAD)}  ${DEB}\n`;
const feed = (...versions) => versions.map((v) => `<link href="https://github.com/Univers42/asap/releases/tag/asap-local-v${v}"/>`).join("\n");

function respond(body, status = 200) {
  const bytes = Buffer.from(body);
  return { ok: status < 400, status, headers: { get: (h) => (h === "content-length" ? String(bytes.length) : null) },
    text: async () => bytes.toString(), json: async () => JSON.parse(bytes.toString()),
    body: (async function* chunks() { yield bytes.subarray(0, 5); yield bytes.subarray(5); })() };
}

// GitHub as the release would answer, with its attestation listing the given digests.
function harness({ feedText = feed("0.6.105", "0.6.106"), payload = PAYLOAD, signed = { "SHA256SUMS.txt": sha(SUMS), [DEB]: sha(PAYLOAD) }, confirm = true, attestationStatus = 200, blocked = false } = {}) {
  const calls = [];
  const events = [];
  let clock = 0;
  const deps = {
    platform: { platform: "linux", arch: "x64", execPath: "/opt/osionos/osionos.bin", env: {}, packaged: true },
    version: "0.6.105", fs, os, path, crypto, now: () => clock,
    probe: { canWrite: () => true, isOwnFile: () => true, findCommand: () => "/usr/bin/pkcon" },
    fetch: async (url) => {
      calls.push(url);
      if (url === FEED_URL) return respond(feedText);
      if (url.endsWith("/SHA256SUMS.txt")) return respond(SUMS);
      if (url.includes("/attestations/")) return respond(JSON.stringify({ attestations: [{ bundle: "signed" }] }), attestationStatus);
      if (url.endsWith(`/${DEB}`)) return respond(payload);
      return respond("", 404);
    },
    verify: (bundle) => { assert.equal(bundle, "signed"); return new Map(Object.entries(signed)); },
    confirm: async (state) => { events.push(["confirm", state.latest, state.kind]); return confirm; },
    installers: { deb: async (o) => { events.push(["install", path.basename(o.file), o.digest, fs.readFileSync(o.file).equals(PAYLOAD)]); return { restart: "relaunch", execPath: o.launcher }; } },
    progress: (p) => events.push(["progress", p.phase, p.percent]),
    // The real one exits inside finish; a blocked quit answers before anything is installed.
    quitThen: async (finish) => {
      events.push(["quit"]);
      if (blocked) return { blocked: true };
      const done = await finish();
      events.push(["restart", done.restart, done.execPath]);
      return { blocked: false };
    },
  };
  return { updater: createUpdater(deps), calls, events, tick: (ms) => { clock += ms; } };
}

test("a newer signed release is confirmed, downloaded, checked, installed, then the app restarts", async () => {
  const h = harness();
  assert.deepEqual(await h.updater.check(), { supported: true, current: "0.6.105", latest: "0.6.106", available: true });
  assert.deepEqual(await h.updater.install("0.6.106"), { ok: true });
  const names = h.events.map((e) => e[0]);
  assert.deepEqual(names.filter((n) => n !== "progress"), ["confirm", "quit", "install", "restart"], "installed only once the app is quitting");
  assert.deepEqual(h.events.find((e) => e[0] === "install"), ["install", DEB, sha(PAYLOAD), true]);
  assert.deepEqual(h.events.find((e) => e[0] === "restart"), ["restart", "relaunch", "/opt/osionos/osionos"]);
  assert.ok(h.events.some((e) => e[0] === "progress" && e[2] === 100));
});

test("a page that will not unload (unsaved changes) gets nothing installed and is told why", async () => {
  const h = harness({ blocked: true });
  const answer = await h.updater.install("0.6.106");
  assert.equal(answer.ok, false);
  assert.match(answer.error, /could not save yet, so it did not restart and nothing was installed/);
  assert.equal(h.events.some((e) => e[0] === "install"), false);
  assert.match((await h.updater.install("0.6.106")).error, /could not save yet/, "the next click tries again, not 'already running'");
});

test("cancelling the box fetches nothing more (UP3)", async () => {
  const h = harness({ confirm: false });
  await h.updater.check();
  const before = h.calls.length;
  assert.deepEqual(await h.updater.install("0.6.106"), { ok: false, cancelled: true });
  assert.equal(h.calls.length, before, "the check came from the 60 s cache and nothing was downloaded");
});

test("check answers from a 60 s cache (UP9)", async () => {
  const h = harness();
  await h.updater.check();
  await h.updater.check();
  assert.equal(h.calls.filter((u) => u === FEED_URL).length, 1);
  h.tick(60_001);
  await h.updater.check();
  assert.equal(h.calls.filter((u) => u === FEED_URL).length, 2);
});

test("a feed with no ASAP Local release is 'could not check', never 'up to date' (UP2)", async () => {
  const state = await harness({ feedText: "<feed><link href=\"https://github.com/Univers42/asap/releases/tag/baas-v1.2.3\"/></feed>" }).updater.check();
  assert.equal(state.available, undefined);
  assert.match(state.error, /lists no ASAP Local release/);
});

test("only the newest version can be installed, and only one install at a time", async () => {
  assert.match((await harness().updater.install("0.6.105")).error, /not the newest/);
  assert.match((await harness({ feedText: feed("0.6.105") }).updater.install("0.6.106")).error, /not the newest/);
  const h = harness();
  const [first, second] = await Promise.all([h.updater.install("0.6.106"), h.updater.install("0.6.106")]);
  assert.deepEqual(first, { ok: true });
  assert.match(second.error, /already running/);
});

test("a file other than the one the workflow signed installs nothing, and says how to update by hand", async () => {
  const h = harness({ payload: Buffer.from("something else") });
  const answer = await h.updater.install("0.6.106");
  assert.match(answer.error, /does not match the digest its release workflow signed[\s\S]*install\.sh \| sh/);
  assert.equal(h.events.some((e) => e[0] === "install" || e[0] === "quit"), false);
  assert.deepEqual(fs.readdirSync(os.tmpdir()).filter((n) => n.startsWith("asap-update-") && fs.statSync(path.join(os.tmpdir(), n)).mtimeMs > Date.now() - 5000), [], "the download is removed");
});

test("a rate-limited attestation API is 'could not check' with the way round it (UP1 d)", async () => {
  const answer = await harness({ attestationStatus: 403 }).updater.install("0.6.106");
  assert.match(answer.error, /attestation API answered 403[\s\S]*install\.sh/);
});

test("the attestation must name this exact file and this SHA256SUMS.txt (UP1 b)", () => {
  const verify = (map) => () => new Map(Object.entries(map));
  assert.equal(trustedDigest([{ bundle: 1 }], DEB, "s", verify({ "SHA256SUMS.txt": "s", [DEB]: "d" })), "d");
  assert.throws(() => trustedDigest([{ bundle: 1 }], DEB, "s", verify({ "SHA256SUMS.txt": "s", "osionos-desktop_0.6.105_amd64.deb": "d" })), /does not list/);
  assert.throws(() => trustedDigest([{ bundle: 1 }], DEB, "s", verify({ "SHA256SUMS.txt": "other", [DEB]: "d" })), /does not list/);
  assert.throws(() => trustedDigest([], DEB, "s", verify({})), /no attestation/);
  const seen = [];
  assert.throws(() => trustedDigest(Array.from({ length: 30 }, (_, i) => ({ bundle: i })), DEB, "s", (b) => { seen.push(b); throw new Error("bad"); }), /bad/);
  assert.equal(seen.length, 10, "at most 10 attestations are read");
});

test("the real 0.6.105 attestation, in the API's reply shape, vouches for its .deb (UP1)", () => {
  const fixture = (name) => fs.readFileSync(path.join(__dirname, "fixtures", "update", name), "utf8");
  const sums = fixture("SHA256SUMS-0.6.105.txt");
  const reply = JSON.parse(JSON.stringify({ attestations: [{ bundle: JSON.parse(fixture("attestation-0.6.105.json")), repository_id: 1 }] }));
  const deb = "osionos-desktop_0.6.105_amd64.deb";
  assert.equal(trustedDigest(reply.attestations, deb, sha(sums), signedDigests), "ce1dbb21e7a91ec588e39dfc141fbd8e51f92856cd41c44be16efa09f4021c66");
  assert.throws(() => trustedDigest(reply.attestations, deb, sha(sums + "\n"), signedDigests), /does not list/, "another SHA256SUMS.txt");
});

test("the IPC refuses a subframe, the web tab, a remote profile and the terminal (UP9)", async () => {
  const handlers = {};
  const called = [];
  // The main window's contents; a remote profile or the terminal host loads another URL in it.
  const contents = (url) => ({ mainFrame: { url } });
  let main = contents("app://osionos/index.html");
  registerUpdateIpc({ handle: (name, fn) => { handlers[name] = fn; } }, {
    allowed: (event) => senderAllowed(event, main),
    updater: { check: async () => { called.push("check"); return "checked"; }, install: async (v) => { called.push(v); return "installed"; } },
  });
  const app = main;
  const webTab = contents("https://example.com/");
  const remote = contents("https://osionos.example/");
  const terminal = contents("app://terminal/index.html");
  const cases = {
    subframe: [app, { sender: app, senderFrame: { url: "app://osionos/index.html" } }],
    webTab: [app, { sender: webTab, senderFrame: webTab.mainFrame }],
    remoteProfile: [remote, { sender: remote, senderFrame: remote.mainFrame }],
    terminal: [terminal, { sender: terminal, senderFrame: terminal.mainFrame }],
  };
  for (const [name, [window, event]] of Object.entries(cases)) {
    main = window;
    assert.deepEqual(await handlers["update:check"](event), REFUSED, name);
    assert.deepEqual(await handlers["update:install"](event, "0.6.106"), REFUSED, name);
  }
  assert.deepEqual(called, []);
  main = app;
  assert.equal(await handlers["update:install"]({ sender: app, senderFrame: app.mainFrame }, "0.6.106"), "installed");
});

// A stand-in for Electron's app: quit() lets the test decide what the windows do.
function quitWorld(onQuit) {
  const { EventEmitter } = require("node:events");
  const app = new EventEmitter();
  const contents = new EventEmitter();
  const log = [];
  app.quit = () => { log.push("quit"); onQuit({ app, contents }); };
  app.relaunch = (options) => log.push(["relaunch", options && options.execPath]);
  app.exit = (code) => log.push(["exit", code]);
  const dialog = { showErrorBox: (title, text) => log.push(["error-box", title, text.split("\n")[0]]) };
  return { app, contents, log, dialog, window: () => ({ isDestroyed: () => false, webContents: contents }) };
}
const settle = () => new Promise((resolve) => setImmediate(resolve));

test("quitThen installs only inside will-quit, then restarts the new copy", async () => {
  const world = quitWorld(({ app }) => setImmediate(() => app.emit("will-quit", { preventDefault: () => world.log.push("held") })));
  const order = [];
  const pending = quitThen(world)(async () => { order.push("installed"); return { restart: "relaunch", execPath: "/opt/osionos/osionos" }; }, {});
  await settle(); await settle();
  assert.deepEqual(order, ["installed"]);
  assert.deepEqual(world.log, ["quit", "held", ["relaunch", "/opt/osionos/osionos"], ["exit", 0]]);
  assert.equal(world.app.listenerCount("will-quit"), 0);
  void pending;
});

test("quitThen answers blocked when the page refuses to unload, and installs nothing", async () => {
  const world = quitWorld(({ contents }) => setImmediate(() => contents.emit("will-prevent-unload", {})));
  let installed = false;
  assert.deepEqual(await quitThen(world)(async () => { installed = true; return { restart: "installer" }; }, {}), { blocked: true });
  assert.equal(installed, false);
  assert.equal(world.app.listenerCount("will-quit"), 0, "a later quit installs nothing");
  assert.equal(world.contents.listenerCount("will-prevent-unload"), 0);
});

test("quitThen: an install that fails on the way out shows why and starts the same copy again", async () => {
  const world = quitWorld(({ app }) => setImmediate(() => app.emit("will-quit", { preventDefault() {} })));
  void quitThen(world)(async () => { throw new Error("The update was not installed: Fatal error: Not authorized"); }, { launcher: "/opt/osionos/osionos" });
  await settle(); await settle();
  assert.deepEqual(world.log.slice(1), [["error-box", "ASAP Local was not updated", "The update was not installed: Fatal error: Not authorized"], ["relaunch", "/opt/osionos/osionos"], ["exit", 0]]);
});

test("quitThen: a quit held past its wait reads as blocked", async () => {
  const world = quitWorld(() => {});
  assert.deepEqual(await quitThen({ ...world, waitMs: 5 })(async () => assert.fail("nothing installs"), {}), { blocked: true });
});
