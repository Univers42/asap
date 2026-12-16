"use strict";

// The Electron side of the app health checks (desktop-app-health.js, ruling apps-os AO17, AO20,
// AO24): what the probe session lets out, what it keeps, and who may ask.

const { it } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { EventEmitter } = require("node:events");
const { openProbeSession, openDeviceState, startAppHealth, PARTITIONS } = require("../desktop-app-health");
const { assertOwnerOnly } = require("./owner-only");

const NATIVE = path.join(__dirname, "..", "native");

// A session whose fetch runs the two webRequest hooks the way Chromium does, then answers from `server`.
function fakeSession({ proxy = "DIRECT", server = () => ({ status: 200 }) } = {}) {
  const ses = new EventEmitter();
  Object.assign(ses, {
    hooks: {}, fetched: [], proxySet: null,
    setPermissionRequestHandler: (fn) => { ses.hooks.permissionRequest = fn; },
    setPermissionCheckHandler: (fn) => { ses.hooks.permissionCheck = fn; },
    setDevicePermissionHandler: (fn) => { ses.hooks.device = fn; },
    setCertificateVerifyProc: (fn) => { ses.hooks.certificate = fn; },
    webRequest: { onBeforeRequest: (fn) => { ses.hooks.before = fn; }, onHeadersReceived: (fn) => { ses.hooks.headers = fn; } },
    resolveProxy: async () => proxy,
    setProxy: async (config) => { ses.proxySet = config; },
    resolveHost: async (host) => ({ endpoints: host === "nowhere.example" ? [] : [{ address: "192.168.1.20" }, { address: "fd00::20" }] }),
    fetch: async (url, options) => {
      ses.fetched.push([url, options]);
      const before = await new Promise((resolve) => ses.hooks.before({ url }, resolve));
      if (before.cancel) throw new Error("net::ERR_BLOCKED_BY_CLIENT");
      const answer = server(url);
      if (answer.error && !answer.status) throw new Error(answer.error);
      const seen = await new Promise((resolve) => ses.hooks.headers({ url, statusCode: answer.status, ip: answer.ip ?? "192.168.1.20", responseHeaders: { "Set-Cookie": ["a=1"], "Content-Type": ["text/plain"] } }, resolve));
      ses.lastHeaders = seen.responseHeaders;
      if (answer.error) throw new Error(answer.error);
      if (answer.status >= 300 && answer.status < 400) throw new Error("Redirect was cancelled");
      const body = { sent: 0, cancelled: false };
      let release = null;
      body.getReader = () => ({
        // `drip`: headers, then a body that never comes until the reader is cancelled.
        read: () => (answer.drip ? new Promise((resolve) => { release = () => resolve({ done: true }); })
          : Promise.resolve(body.sent < (answer.chunks ?? 1) ? (body.sent += 1, { done: false, value: new Uint8Array(1024) }) : { done: true })),
        cancel: async () => { body.cancelled = true; if (release) release(); },
      });
      ses.lastBody = body;
      return { status: answer.status, body };
    },
  });
  return ses;
}
// Electron's `session`: one fake session per partition name.
function fakeElectron(options) {
  const sessions = {};
  return { sessions, fromPartition: (name) => (sessions[name] ??= fakeSession(options)) };
}

it("both probe sessions keep nothing, grant nothing and send only the URL being asked (AO17)", async () => {
  const electron = fakeElectron();
  const probe = openProbeSession(electron);
  await probe.ready;
  // In memory: a "persist:" partition would keep cookies and a cache between runs.
  assert.deepEqual(Object.keys(electron.sessions).sort(), Object.values(PARTITIONS).sort());
  assert.ok(Object.values(PARTITIONS).every((name) => !name.startsWith("persist:")));
  const direct = electron.sessions[PARTITIONS.direct];
  const system = electron.sessions[PARTITIONS.system];
  // The direct session never asks a proxy; the other keeps the system's own setting.
  assert.deepEqual([direct.proxySet, system.proxySet], [{ mode: "direct" }, null]);
  for (const ses of [direct, system]) {
    assert.equal(ses.hooks.permissionCheck(), false);
    assert.equal(ses.hooks.device(), false);
    let granted = null;
    ses.hooks.permissionRequest(null, "geolocation", (answer) => { granted = answer; });
    assert.equal(granted, false);
    const download = { prevented: false, preventDefault() { this.prevented = true; } };
    ses.emit("will-download", download);
    assert.equal(download.prevented, true);
  }
  // Nothing is being asked: any request is cancelled, the asked URL included once its check is over.
  const cancelled = (ses, url) => new Promise((resolve) => ses.hooks.before({ url }, resolve));
  assert.deepEqual(await cancelled(direct, "http://192.168.1.20/health"), { cancel: true });
  assert.deepEqual(await probe.request("http://192.168.1.20/health"), { status: 200, ip: "192.168.1.20", proxied: false });
  assert.deepEqual(await cancelled(direct, "http://192.168.1.20/health"), { cancel: true });
  // No path was named: the check went out direct, and the other session saw nothing.
  assert.equal(system.fetched.length, 0);
  const [url, options] = direct.fetched[0];
  assert.deepEqual([url, options.method, options.credentials, options.redirect, options.cache], ["http://192.168.1.20/health", "GET", "omit", "manual", "no-store"]);
  assert.deepEqual(direct.lastHeaders, { "Content-Type": ["text/plain"] });
  assert.deepEqual(await probe.resolve("crm.example"), ["192.168.1.20", "fd00::20"]);
  assert.deepEqual(await probe.resolve("nowhere.example"), []);
});

it("a redirect is an answer and its target is never asked; a long body is cut at 4 KiB", async () => {
  const server = (url) => {
    if (url.endsWith("/moved")) return { status: 302, ip: "10.0.0.9" };
    if (url.endsWith("/big")) return { status: 200, chunks: 64 };
    if (url.endsWith("/reset")) return { status: 302, error: "net::ERR_CONNECTION_RESET" };
    if (url.endsWith("/a%20b")) return { status: 204 };
    return { error: "net::ERR_CONNECTION_REFUSED" };
  };
  const electron = fakeElectron({ server });
  const probe = openProbeSession(electron);
  const direct = electron.sessions[PARTITIONS.direct];
  assert.deepEqual(await probe.request("http://10.0.0.9/moved"), { status: 302, ip: "10.0.0.9", proxied: false });
  assert.equal(direct.fetched.length, 1);
  await probe.request("http://10.0.0.9/big");
  assert.deepEqual([direct.lastBody.sent, direct.lastBody.cancelled], [4, true]);
  await assert.rejects(probe.request("http://10.0.0.9/"), /ERR_CONNECTION_REFUSED/);
  // A 3xx header followed by a broken connection is a failure, not an answer.
  await assert.rejects(probe.request("http://10.0.0.9/reset"), /ERR_CONNECTION_RESET/);
  // Chromium reports the normalised URL to the hooks: a path with a space is asked as it will be seen.
  assert.equal((await probe.request("http://10.0.0.9/a b")).status, 204);
  // Two checks of one URL at once: the first to finish does not close the door on the second.
  const both = [probe.request("http://10.0.0.9/big"), probe.request("http://10.0.0.9/big")];
  assert.deepEqual((await Promise.all(both)).map((answer) => answer.status), [200, 200]);
});

it("a body that never comes ends with the check that asked for it", async () => {
  const electron = fakeElectron({ server: () => ({ status: 200, drip: true }) });
  const probe = openProbeSession(electron);
  const controller = new AbortController();
  const pending = probe.request("http://10.0.0.9/slow", controller.signal);
  await new Promise((resolve) => setTimeout(resolve, 10));
  controller.abort();
  assert.equal((await pending).status, 200);
  assert.equal(electron.sessions[PARTITIONS.direct].lastBody.cancelled, true);
});

it("keeps Chromium's verdict on a certificate and reports what it saw", async () => {
  const electron = fakeElectron();
  const probe = openProbeSession(electron);
  let verdict = null;
  electron.sessions[PARTITIONS.system].hooks.certificate({ hostname: "crm.example", verificationResult: "net::ERR_CERT_AUTHORITY_INVALID", certificate: { issuerName: "Home CA", validExpiry: 2_000_000_000 } }, (code) => { verdict = code; });
  assert.equal(verdict, -3);
  assert.deepEqual(probe.certificateOf("crm.example"), { issuer: "Home CA", expiresAt: 2_000_000_000_000, trusted: false });
  assert.equal(probe.certificateOf("other.example"), null);
});

it("only a check that asks for it goes through the system's proxy, and says so (SB16)", async () => {
  const electron = fakeElectron({ proxy: "PROXY proxy.corp:3128" });
  const probe = openProbeSession(electron);
  await probe.ready;
  assert.equal((await probe.request("https://app.example/", undefined, { direct: false })).proxied, true);
  assert.equal((await probe.request("http://192.168.1.20/", undefined, { direct: true })).proxied, false);
  assert.deepEqual([electron.sessions[PARTITIONS.system].fetched.length, electron.sessions[PARTITIONS.direct].fetched.length], [1, 1]);
  assert.equal(electron.sessions[PARTITIONS.direct].proxySet.mode, "direct");
});

it("health is off when the direct session cannot be set", async () => {
  const electron = fakeElectron();
  electron.fromPartition(PARTITIONS.direct).setProxy = async () => { throw new Error("proxy refused"); };
  const ipcMain = { handled: [], handle(channel) { this.handled.push(channel); }, on(channel) { this.handled.push(channel); } };
  const errors = [];
  const original = console.error;
  console.error = (...args) => errors.push(args.join(" "));
  try {
    assert.equal(await startAppHealth({ session: electron, ipcMain, app: new EventEmitter(), allowed: () => true, window: () => null, nativeDir: NATIVE, stateFile: "/nonexistent/state.json", scope: "user:o", apps: {} }), null);
  } finally {
    console.error = original;
  }
  assert.deepEqual([ipcMain.handled, errors.length], [[], 1]);
});

it("consent and pins of the device survive a restart, and removing an app removes only its pins", async () => {
  const dir = fs.mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), "app-health-"));
  try {
    const file = path.join(dir, "app-health.json");
    const { readJson, writeJson } = await import("../native/jsonStore.mjs");
    const { createProbeConsent } = await import("../native/probeConsent.mjs");
    const open = () => openDeviceState({ file, readJson, writeJson, createProbeConsent });
    const key = (appId, endpointId) => JSON.stringify(["user:o", appId, endpointId]);
    const first = open();
    first.consent.grant({ scope: "user:o", appId: "a", origin: "http://192.168.1.20" });
    first.pins.set(key("a", "primary"), "lan");
    first.pins.set(key("a", "e1"), "lan");
    first.pins.set(key("a2", "primary"), "public");
    const second = open();
    assert.equal(second.consent.allowedToProbe({ scope: "user:o", appId: "a", origin: "http://192.168.1.20", isPrivate: true }), true);
    assert.equal(second.pins.get(key("a", "e1")), "lan");
    second.pins.deleteApp("user:o", "a");
    const third = open();
    assert.deepEqual([third.pins.get(key("a", "primary")), third.pins.get(key("a", "e1")), third.pins.get(key("a2", "primary"))], [undefined, undefined, "public"]);
    assertOwnerOnly(file);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

it("asks nothing at launch, answers only the app's top frame, and stops while minimised (AO21, AO24)", async () => {
  const dir = fs.mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), "app-health-"));
  const electron = fakeElectron();
  const ses = electron.fromPartition(PARTITIONS.direct);
  const ipcMain = { handlers: {}, handle(channel, fn) { this.handlers[channel] = fn; }, on(channel, fn) { this.handlers[channel] = fn; } };
  const win = Object.assign(new EventEmitter(), { sent: [], isDestroyed: () => false });
  win.webContents = { send: (channel, change) => win.sent.push([channel, change.appId, change.state]) };
  const rows = [{ _id: "a" }, { _id: "b" }];
  let written = null;
  const settled = () => new Promise((resolve) => setTimeout(resolve, 20));
  try {
    const health = await startAppHealth({
      session: electron, ipcMain, app: new EventEmitter(), allowed: (event) => event.top === true, window: () => win, nativeDir: NATIVE,
      stateFile: path.join(dir, "app-health.json"), scope: "user:o", limits: { minIntervalMs: 60_000 },
      apps: {
        rows: () => rows, endpointsOf: (row) => [{ id: "primary", url: `http://192.168.1.${row._id === "a" ? 20 : 30}/`, origin: `http://192.168.1.${row._id === "a" ? 20 : 30}`, network: "lan" }],
        targetOf: (endpoint) => endpoint.url, classOf: () => "lan", ownPorts: () => [], onWritten: (listener) => { written = listener; },
      },
    });
    await settled();
    assert.deepEqual([ses.fetched, health.size(), typeof written], [[], 0, "function"]);
    ipcMain.handlers["apps:health-check"]({ top: false }, "a");
    ipcMain.handlers["apps:health-check"]({ top: true }, { $ne: null });
    ipcMain.handlers["apps:health-check"]({ top: true }, "x".repeat(201));
    assert.deepEqual([health.size(), await ipcMain.handlers["apps:health-list"]({ top: false })], [0, []]);
    win.emit("minimize");
    ipcMain.handlers["apps:health-check"]({ top: true }, "a");
    await settled();
    assert.deepEqual([ses.fetched.length, win.sent], [0, [["apps:health-changed", "a", "checking"]]]);
    win.emit("restore");
    await settled();
    assert.deepEqual(ses.fetched.map(([url]) => url), ["http://192.168.1.20/"]);
    assert.deepEqual((await ipcMain.handlers["apps:health-list"]({ top: true })).map((s) => [s.appId, s.state, s.status]), [["a", "up", 200]]);
    health.pause();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
