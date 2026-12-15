"use strict";
// The packaged tour failed on `network failed: net::ERR_ABORTED` with no url (release runs
// 49465967287 Linux, 49491698216 macOS): Network.loadingFailed carries only a requestId, so the
// collector has to join it with that request's Network.requestWillBeSent.
const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const { pathToFileURL } = require("node:url");

const load = () => import(pathToFileURL(path.join(__dirname, "smoke", "smoke-cdp.mjs")).href);
const sent = (requestId, url, type, frameId) => ({ method: "Network.requestWillBeSent", params: { requestId, type, frameId, request: { url } } });
const failed = (requestId, extra = {}) => ({ method: "Network.loadingFailed", params: { requestId, type: "Fetch", errorText: "net::ERR_ABORTED", canceled: true, ...extra } });

test("a failed load names its url, resource type, frame and canceled flag", async () => {
  const { joinRequests, pick } = await load();
  const requests = new Map();
  joinRequests(requests, sent("7", "app://osionos/api/pages?x=1", "Fetch", "F1"));
  const e = failed("7");
  joinRequests(requests, e);
  assert.equal(pick(e), "network failed: net::ERR_ABORTED Fetch app://osionos/api/pages?x=1 frame F1 canceled");
  assert.equal(requests.size, 0, "a failed request leaves the map");
});

test("a finished request leaves the map, so a long tour does not grow it", async () => {
  const { joinRequests } = await load();
  const requests = new Map();
  joinRequests(requests, sent("1", "app://osionos/a.js", "Script", "F1"));
  joinRequests(requests, { method: "Network.loadingFinished", params: { requestId: "1" } });
  assert.equal(requests.size, 0);
});

test("a failure whose request was sent before the collector attached still prints, marked unseen", async () => {
  const { joinRequests, pick } = await load();
  const e = failed("9", { canceled: false, blockedReason: "csp" });
  joinRequests(new Map(), e);
  assert.equal(pick(e), "network failed: net::ERR_ABORTED Fetch (url unseen) csp");
});

test("a redirect keeps the latest url for the same requestId", async () => {
  const { joinRequests, pick } = await load();
  const requests = new Map();
  joinRequests(requests, sent("3", "https://a.test/old", "Document", "F2"));
  joinRequests(requests, sent("3", "https://a.test/new", "Document", "F2"));
  const e = failed("3", { type: "Document" });
  joinRequests(requests, e);
  assert.equal(pick(e), "network failed: net::ERR_ABORTED Document https://a.test/new frame F2 canceled");
});

// The tour's own Page.reload cancelled a still-loading app://files/index.html frame (dry run
// 49495341731, Linux): it waits until no Document load is in flight before reloading.
test("documentsInFlight lists a frame load until it finishes or fails", async () => {
  const { joinRequests, documentsInFlight } = await load();
  const requests = new Map();
  joinRequests(requests, sent("5", "app://files/index.html", "Document", "F9"));
  joinRequests(requests, sent("6", "app://osionos/api/events", "EventSource", "F1"));
  assert.deepEqual(documentsInFlight(requests), ["app://files/index.html"]);
  joinRequests(requests, { method: "Network.loadingFinished", params: { requestId: "5" } });
  assert.deepEqual(documentsInFlight(requests), []);
});
