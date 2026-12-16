"use strict";
// The device's health checks of the owner's apps (Apps OS S1, ruling apps-os AO17, AO19–AO21,
// AO24). One in-memory session sends nothing but the exact URL a check is asking for; a
// redirect is never followed; results go to the app's own window and nowhere else. Nothing is
// asked at launch: an app is checked from the moment its owner opens, adds or re-checks it.

const path = require("node:path");
const { pathToFileURL } = require("node:url");

// No "persist:" prefix: both sessions live in memory and keep no cookie or storage. An address
// that resolves anywhere but the public internet goes out on the direct one, which never asks a
// proxy: a fixed proxy or a PAC file would otherwise see the owner's private hosts and answer
// for them (SB16). A public address keeps the system's proxy, as the owner's browser does.
const PARTITIONS = Object.freeze({ direct: "app-health-direct", system: "app-health" });
// Caveat: a health page is never parsed, so only the first 4 KiB are read and the rest is
// dropped; a server that answers slowly past that point still reads as up.
const BODY_MAX = 4096;
const ID_MAX = 200;

async function drain(response, signal) {
  const reader = response.body && response.body.getReader();
  if (!reader) return;
  const stop = () => { reader.cancel().catch(() => {}); };
  // A server that drips its body must not outlive the check that asked it.
  if (signal) signal.addEventListener("abort", stop, { once: true });
  let read = 0;
  try {
    while (read < BODY_MAX) {
      const { done, value } = await reader.read();
      if (done) return;
      read += value.byteLength;
    }
  } finally {
    if (signal) signal.removeEventListener("abort", stop);
    stop();
  }
}

const withoutCookies = (headers) => Object.fromEntries(Object.entries(headers || {}).filter(([name]) => name.toLowerCase() !== "set-cookie"));

// One hardened session: grants nothing, downloads nothing, and lets out only a URL that is
// being asked on it right now.
function harden(ses, certificates) {
  const asked = new Map();
  const answers = new Map();
  ses.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
  ses.setPermissionCheckHandler(() => false);
  ses.setDevicePermissionHandler(() => false);
  ses.on("will-download", (event) => event.preventDefault());
  // Fail closed: anything that is not a URL being asked right now is cancelled.
  ses.webRequest.onBeforeRequest((details, callback) => callback({ cancel: !asked.has(details.url) }));
  ses.webRequest.onHeadersReceived((details, callback) => {
    if (asked.has(details.url)) answers.set(details.url, { status: details.statusCode, ip: details.ip || null });
    callback({ responseHeaders: withoutCookies(details.responseHeaders) });
  });
  // Observes the certificate Chromium judged and keeps Chromium's own verdict (-3).
  // Caveat: Chromium caches a verdict, so this is called on a first connection, not on each check.
  ses.setCertificateVerifyProc((request, callback) => {
    const { issuerName = "", validExpiry = 0 } = request.certificate || {};
    certificates.set(request.hostname, { issuer: issuerName, expiresAt: validExpiry * 1000, trusted: request.verificationResult === "net::OK" });
    callback(-3);
  });
  return { ses, asked, answers };
}

// The probe's two sessions. request(url, signal, { direct }) => { status, ip, proxied } for any
// HTTP answer, a redirect included (measured on Electron 44.8.0, Linux and macOS: a main-process
// session.fetch passes both webRequest hooks with details.ip, and with redirect "manual"
// Chromium cancels the hop without asking its target). `direct` defaults to true: the proxy is
// the path a caller has to ask for. resolve(host) => addresses, never through a proxy. ready
// rejects when the direct session could not be set, and then nothing may be asked.
function openProbeSession(session) {
  const certificates = new Map();
  const direct = harden(session.fromPartition(PARTITIONS.direct), certificates);
  const system = harden(session.fromPartition(PARTITIONS.system), certificates);
  async function request(url, signal, { direct: isDirect = true } = {}) {
    // Chromium reports the normalised URL to the hooks: ask for that exact one.
    const href = new URL(url).href;
    const { ses, asked, answers } = isDirect ? direct : system;
    const proxied = !isDirect && (await ses.resolveProxy(href)) !== "DIRECT";
    asked.set(href, (asked.get(href) || 0) + 1);
    try {
      const response = await ses.fetch(href, { method: "GET", credentials: "omit", redirect: "manual", cache: "no-store", signal });
      await drain(response, signal);
      const seen = answers.get(href);
      return { status: seen ? seen.status : response.status, ip: seen ? seen.ip : null, proxied };
    } catch (e) {
      const hop = answers.get(href);
      if (hop && hop.status >= 300 && hop.status < 400 && /redirect/i.test(String(e && e.message))) return { ...hop, proxied };
      throw e;
    } finally {
      const left = asked.get(href) - 1;
      if (left > 0) asked.set(href, left);
      else { asked.delete(href); answers.delete(href); }
    }
  }
  const resolve = async (host) => (((await direct.ses.resolveHost(host)) || {}).endpoints || []).map((endpoint) => endpoint.address);
  return { request, resolve, certificateOf: (hostname) => certificates.get(hostname) || null, ready: direct.ses.setProxy({ mode: "direct" }) };
}

const isObject = (x) => x !== null && typeof x === "object" && !Array.isArray(x);

// The consent and the pins of this device, in one file of the install, held in memory between
// writes (this process is its only writer).
function openDeviceState({ file, readJson, writeJson, createProbeConsent }) {
  const store = { name: "app_health", isValid: isObject, empty: {} };
  let saved = readJson(file, store);
  const keep = (next) => { saved = next; writeJson(file, saved, store); };
  const pinsOf = () => (isObject(saved.pins) ? saved.pins : {});
  return {
    consent: createProbeConsent({ read: () => saved.consent, write: (consent) => keep({ ...saved, consent }) }),
    pins: {
      get: (key) => pinsOf()[key],
      set: (key, value) => keep({ ...saved, pins: { ...pinsOf(), [key]: value } }),
      // A pin's key is JSON [scope, appId, endpointId]: every key of one app shares this prefix.
      deleteApp: (scope, appId) => {
        const prefix = `${JSON.stringify([scope, appId]).slice(0, -1)},`;
        const kept = Object.entries(pinsOf()).filter(([key]) => !key.startsWith(prefix));
        if (kept.length !== Object.keys(pinsOf()).length) keep({ ...saved, pins: Object.fromEntries(kept) });
      },
    },
  };
}

// apps { rows, endpointsOf, targetOf, classOf, ownPorts, onWritten(listener) }: the owner's rows,
// the app's own address readers (localApps.mjs over the codec) and the ports this app listens on. window(): the app's window, or
// null. allowed(event): the C12 check that a call comes from the app's top frame.
// Returns the service, or null when the direct session or the state file failed (then no channel
// is registered and the app shows no health).
async function startAppHealth({ session, ipcMain, app, allowed, window, nativeDir, stateFile, scope, apps, limits }) {
  const load = (file) => import(pathToFileURL(path.join(nativeDir, file)).href);
  const [{ createAppProbe }, { createAppHealth }, { createHealthScheduler }, { createProbeConsent }, { readJson, writeJson }] = await Promise.all(
    ["appProbe.mjs", "appHealth.mjs", "healthSchedule.mjs", "probeConsent.mjs", "jsonStore.mjs"].map(load));
  let probeSession;
  let state;
  try {
    probeSession = openProbeSession(session);
    await probeSession.ready;
    state = openDeviceState({ file: stateFile, readJson, writeJson, createProbeConsent });
  } catch (e) {
    console.error("[desktop] app health is off:", e && e.message ? e.message : e);
    return null;
  }
  const probe = createAppProbe({ resolve: probeSession.resolve, request: probeSession.request, classOf: apps.classOf, ownPorts: apps.ownPorts });
  const health = createAppHealth({
    scope, rows: apps.rows, endpointsOf: apps.endpointsOf, targetOf: apps.targetOf, consent: state.consent, pins: state.pins,
    createScheduler: (options) => createHealthScheduler({ ...options, limits }),
    probe: async (endpoint, pinned, signal) => ({ ...(await probe(endpoint, pinned, signal)), certificate: probeSession.certificateOf(new URL(endpoint.url).hostname) }),
    onChange: (change) => {
      const win = window();
      if (win && !win.isDestroyed()) win.webContents.send("apps:health-changed", change);
    },
  });
  apps.onWritten((change) => health.written(change));
  ipcMain.handle("apps:health-list", (event) => (allowed(event) ? health.list() : []));
  ipcMain.on("apps:health-check", (event, appId) => {
    if (allowed(event) && typeof appId === "string" && appId !== "" && appId.length <= ID_MAX) health.check(appId);
  });
  // AO21: nothing is checked while the app's window is minimised.
  const watch = (win) => {
    win.on("minimize", () => { if (win === window()) health.pause(); });
    win.on("restore", () => { if (win === window()) health.resume(); });
  };
  const open = window();
  if (open && !open.isDestroyed()) watch(open);
  app.on("browser-window-created", (_event, win) => watch(win));
  return health;
}

module.exports = { startAppHealth, openProbeSession, openDeviceState, PARTITIONS };
