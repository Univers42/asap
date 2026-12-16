"use strict";

// One health check (native/appProbe.mjs, ruling apps-os AO17): where a name resolves is judged
// before anything is sent, and a request is counted so "sent nothing" is a fact, not a hope.

const { it } = require("node:test");
const assert = require("node:assert/strict");

const CLASSES = { "127.0.0.1": "loopback", "192.168.1.20": "lan", "10.0.0.9": "lan", "100.100.1.2": "tailnet", "93.184.216.34": "public", "169.254.169.254": null };
const classOf = (address) => (address in CLASSES ? CLASSES[address] : null);

// By default the server answers from the first address its name resolves to.
async function setup({ dns = {}, answer = null, ownPorts = () => [] } = {}) {
  const { createAppProbe } = await import("../native/appProbe.mjs");
  const sent = [];
  const paths = [];
  let tick = 0;
  const probe = createAppProbe({
    classOf, ownPorts, now: () => (tick += 5), clock: () => 1000,
    resolve: async (host) => { if (!(host in dns)) throw new Error("net::ERR_NAME_NOT_RESOLVED"); return dns[host]; },
    request: async (url, _signal, options) => {
      sent.push(url);
      paths.push(options.direct ? "direct" : "system");
      if (answer instanceof Error) throw answer;
      return answer ?? { status: 200, ip: dns[new URL(url).hostname.replace(/^\[|\]$/g, "")][0] };
    },
  });
  return { probe, sent, paths };
}

it("asks a literal address of its recorded class and reports any HTTP answer as up", async () => {
  const { probe, sent } = await setup({ dns: { "192.168.1.20": ["192.168.1.20"] }, answer: { status: 503, ip: "192.168.1.20" } });
  const result = await probe({ url: "http://192.168.1.20/", target: "http://192.168.1.20/health", network: "lan" }, null);
  assert.deepEqual(sent, ["http://192.168.1.20/health"]);
  assert.deepEqual(result, { ok: true, checkedAt: 1000, addresses: ["192.168.1.20"], resolved: "lan", status: 503, dnsMs: 5, httpMs: 5, error: null, outcome: "up" });
});

it("sends nothing when a name no longer resolves to the class this device first saw", async () => {
  const { probe, sent } = await setup({ dns: { "crm.example": ["10.0.0.9"] } });
  const result = await probe({ url: "https://crm.example/", network: "named" }, "public");
  assert.deepEqual([result.ok, result.outcome, result.resolved, sent], [false, "address_changed", "lan", []]);
  // The same answer is fine when it is what was pinned, and a first check trusts what it sees.
  assert.equal((await probe({ url: "https://crm.example/", network: "named" }, "lan")).outcome, "up");
  assert.deepEqual([(await probe({ url: "https://crm.example/", network: "named" }, null)).resolved, sent.length], ["lan", 2]);
});

it("sends nothing to an address no app may be reached at, whatever name points there", async () => {
  const { probe, sent } = await setup({ dns: { "meta.example": ["93.184.216.34", "169.254.169.254"], "192.168.1.20": ["127.0.0.1"] } });
  assert.equal((await probe({ url: "http://meta.example/", network: "named" }, null)).outcome, "refused_address");
  assert.equal((await probe({ url: "http://192.168.1.20/", network: "lan" }, null)).outcome, "address_changed");
  assert.deepEqual(sent, []);
});

it("reads the address Chromium connected to: a rebind between resolve and connect is a change", async () => {
  const { probe } = await setup({ dns: { "app.example": ["93.184.216.34"] }, answer: { status: 200, ip: "192.168.1.20" } });
  const result = await probe({ url: "https://app.example/", network: "named" }, "public");
  assert.deepEqual([result.ok, result.outcome, result.status], [false, "address_changed", null]);
});

it("names a name with addresses in two classes as both, in one order", async () => {
  const { probe } = await setup({ dns: { "both.example": ["93.184.216.34", "10.0.0.9"] }, answer: { status: 200, ip: "10.0.0.9" } });
  assert.deepEqual([(await probe({ url: "http://both.example/", network: "named" }, null)).resolved, (await probe({ url: "http://both.example/", network: "named" }, "lan+public")).outcome], ["lan+public", "up"]);
});

it("never rejects: each failure reads as what the owner can do about it", async () => {
  const cases = [["net::ERR_CERT_AUTHORITY_INVALID", "certificate"], ["net::ERR_CONNECTION_REFUSED", "unreachable"], ["net::ERR_TIMED_OUT", "timeout"], ["something else", "unreachable"]];
  for (const [message, outcome] of cases) {
    const { probe } = await setup({ dns: { "10.0.0.9": ["10.0.0.9"] }, answer: new Error(message) });
    const result = await probe({ url: "https://10.0.0.9/", network: "lan" }, null);
    assert.deepEqual([result.ok, result.outcome, result.error], [false, outcome, message.startsWith("net::") ? message : null], message);
  }
  const { probe } = await setup({ answer: new Error("aborted") });
  assert.deepEqual([(await probe({ url: "http://gone.example/", network: "named" }, null)).outcome, (await probe({ url: "http://[::1]:1/", network: "loopback" }, null)).outcome], ["unresolved", "unresolved"]);
  const aborted = await (await setup({ dns: { "10.0.0.9": ["10.0.0.9"] }, answer: new Error("net::ERR_ABORTED") })).probe({ url: "http://10.0.0.9/", network: "lan" }, null, { aborted: true });
  assert.equal(aborted.outcome, "timeout");
});

it("keeps every address that is not public away from a proxy (SB16)", async () => {
  const { probe, paths } = await setup({ dns: { "10.0.0.9": ["10.0.0.9"], "app.example": ["93.184.216.34"], "both.example": ["93.184.216.34", "10.0.0.9"], "127.0.0.1": ["127.0.0.1"] } });
  for (const [url, network] of [["http://10.0.0.9/", "lan"], ["https://app.example/", "named"], ["http://both.example/", "named"], ["http://127.0.0.1:3000/", "loopback"]]) await probe({ url, network }, null);
  assert.deepEqual(paths, ["direct", "system", "direct", "direct"]);
});

it("trusts a proxy's connection for a public address only, and an answer with no address likewise", async () => {
  const dns = { "app.example": ["93.184.216.34"], "10.0.0.9": ["10.0.0.9"] };
  // The proxy sits on the LAN: its address is not where the app is.
  const proxied = await setup({ dns, answer: { status: 200, ip: "10.0.0.1", proxied: true } });
  assert.equal((await proxied.probe({ url: "https://app.example/", network: "named" }, "public")).outcome, "up");
  const silent = await setup({ dns, answer: { status: 200, ip: null } });
  assert.equal((await silent.probe({ url: "https://app.example/", network: "named" }, "public")).outcome, "up");
  assert.equal((await silent.probe({ url: "http://10.0.0.9/", network: "lan" }, null)).outcome, "address_changed");
});

it("never asks a port this app itself listens on, read from the live set at each check (AO15)", async () => {
  let own = [41234];
  const { probe, sent } = await setup({ dns: { "127.0.0.1": ["127.0.0.1"], localhost: ["127.0.0.1"], "10.0.0.9": ["10.0.0.9"] }, ownPorts: () => own });
  assert.equal((await probe({ url: "http://127.0.0.1:41234/", network: "loopback" }, null)).outcome, "refused_address");
  assert.equal((await probe({ url: "http://localhost:41234/", target: "http://localhost:41234/health", network: "named" }, null)).outcome, "refused_address");
  assert.deepEqual(sent, []);
  // The same port on another machine is somebody else's, and another loopback port is an app.
  assert.equal((await probe({ url: "http://10.0.0.9:41234/", network: "lan" }, null)).outcome, "up");
  assert.equal((await probe({ url: "http://127.0.0.1:3000/", network: "loopback" }, null)).outcome, "up");
  own = [80];
  assert.deepEqual([(await probe({ url: "http://127.0.0.1/", network: "loopback" }, null)).outcome, (await probe({ url: "http://127.0.0.1:41234/", network: "loopback" }, null)).outcome], ["refused_address", "up"]);
});
