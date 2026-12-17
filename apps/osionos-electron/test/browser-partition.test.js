"use strict";
// The web tab's partition (ADR 0111): refuse-all handlers, LAN off the system proxy and the
// public-to-private request filter, against a fake session (electron is not installed here).

const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const { openPartition, clearPartition, PARTITION } = require("../desktop-browser-partition");
const { createOwnNetwork } = require("../desktop-browser-network");
const { isRetryable } = require("../desktop-browser-retry");
const { fakeSession } = require("./support/fake-browser");

// This machine sits on 203.0.113.0/24, a range no private-address rule knows.
const interfaces = () => ({ eth0: [{ cidr: "203.0.113.5/24" }] });

async function open({ proxy, resolveHost = async () => ({ endpoints: [] }), problems = [], ownerHosts = [] } = {}) {
  const ses = fakeSession(proxy);
  const asked = [];
  const session = { fromPartition: (name) => { asked.push(name); return ses; } };
  const network = createOwnNetwork({ resolveHost, networkInterfaces: interfaces });
  for (const host of ownerHosts) await network.addOwnerHost(host);
  const got = await openPartition({ session, network, onReport: (contents, patch) => problems.push({ contents, ...patch }) });
  return { ses, got, asked };
}

const decide = (ses, details) => new Promise((resolve) => ses.handlers.beforeRequest(details, resolve));
const answer = (ses, details) => {
  let got = "no answer";
  ses.handlers.headersReceived(details, (response) => { got = response; });
  return got;
};
const frame = (url, top = url) => ({ url, top: { url: top } });
const sub = (url, page, top) => ({ url, resourceType: "xhr", frame: page === null ? null : frame(page, top) });

describe("openPartition", () => {
  it("opens persist:osionos-browser only when asked (WM1)", async () => {
    const { ses, got, asked } = await open();
    assert.equal(got, ses);
    assert.deepEqual(asked, [PARTITION]);
    assert.equal(PARTITION, "persist:osionos-browser");
  });

  it("refuses every permission, openExternal and every device (BD15, BM3)", async () => {
    const { ses } = await open();
    for (const permission of ["openExternal", "media", "geolocation", "notifications", "clipboard-read", "fullscreen"]) {
      let answer = null;
      ses.handlers.request(null, permission, (granted) => { answer = granted; }, {});
      assert.equal(answer, false, permission);
      assert.equal(ses.handlers.check(null, permission, "https://example.com", {}), false, permission);
    }
    assert.equal(ses.handlers.device({ deviceType: "usb" }), false);
  });

  it("turns the spell checker off (WM6)", async () => {
    const { ses } = await open();
    assert.equal(ses.spell, false);
  });

  it("cancels a download and reports it as blocked", async () => {
    const problems = [];
    const { ses } = await open({ problems });
    let prevented = false;
    const contents = { id: 7 };
    ses.events["will-download"]({ preventDefault: () => { prevented = true; } }, {}, contents);
    assert.equal(prevented, true);
    assert.deepEqual(problems, [{ contents, problem: { kind: "blocked", detail: "download" } }]);
  });

  it("sends the private ranges direct and keeps the system proxy for the rest (SB16)", async () => {
    const { ses } = await open({ proxy: "PROXY corp:8080" });
    assert.equal(ses.proxies.length, 1);
    const { proxyRules, proxyBypassRules } = ses.proxies[0];
    assert.equal(proxyRules, "http://corp:8080");
    for (const rule of ["<local>", "*.lan", "*.local", "*.home.arpa", "*.internal", "127.0.0.0/8", "10.0.0.0/8", "172.16.0.0/12", "192.168.0.0/16", "100.64.0.0/10", "169.254.0.0/16", "[::1]", "fc00::/7", "fe80::/10"]) {
      assert.ok(proxyBypassRules.split(";").includes(rule), rule);
    }
  });

  it("leaves a direct connection alone (SB16)", async () => {
    const { ses } = await open({ proxy: "DIRECT" });
    assert.deepEqual(ses.proxies, []);
  });
});

describe("clearPartition (ruling apps-one-runtime OR11)", () => {
  it("empties storage, caches, logins, names and sockets, each step after the one before", async () => {
    const steps = [];
    const ses = {};
    for (const name of ["clearStorageData", "clearCache", "clearCodeCaches", "clearAuthCache", "clearHostResolverCache", "closeAllConnections"]) {
      ses[name] = async (...args) => {
        steps.push(`${name}(${args.map((arg) => JSON.stringify(arg)).join()}) starts`);
        await new Promise(setImmediate);
        steps.push(`${name} ends`);
      };
    }
    await clearPartition(ses);
    assert.deepEqual(steps, [
      "clearStorageData() starts", "clearStorageData ends",
      "clearCache() starts", "clearCache ends",
      "clearCodeCaches({}) starts", "clearCodeCaches ends",
      "clearAuthCache() starts", "clearAuthCache ends",
      "clearHostResolverCache() starts", "clearHostResolverCache ends",
      "closeAllConnections() starts", "closeAllConnections ends",
    ]);
  });

  it("stops at the step that fails and rejects with it", async () => {
    const steps = [];
    const ses = {
      clearStorageData: async () => { steps.push("storage"); },
      clearCache: async () => { throw new Error("disk gone"); },
      clearCodeCaches: async () => { steps.push("code"); },
    };
    await assert.rejects(clearPartition(ses), /disk gone/);
    assert.deepEqual(steps, ["storage"]);
  });
});

const dns = { "rebind.example": ["10.0.0.5"], "both.example": ["93.184.216.34", "127.0.0.1"], "example.com": ["93.184.216.34"], "v6.example": ["::1"], "nas.example": ["10.0.0.5"], "inprefix.example": ["203.0.113.9"] };

describe("the public-to-private request filter (BM1)", () => {
  const resolveHost = async (host) => {
    if (host === "broken.example") throw new Error("ENOTFOUND");
    return { endpoints: (dns[host] || []).map((address) => ({ address })) };
  };

  const cases = [
    ["a public page to loopback", sub("http://127.0.0.1:631/", "https://evil.example/"), true],
    ["a public page to a name resolving private", sub("http://rebind.example/", "https://evil.example/"), true],
    ["a public page to a name with one private answer", sub("https://both.example/", "https://evil.example/"), true],
    ["a public page to a name resolving to ::1", sub("http://v6.example/", "https://evil.example/"), true],
    ["a public page to a .lan name", sub("http://nas.lan/", "https://evil.example/"), true],
    ["a public page to a decimal loopback literal", sub("http://2130706433/", "https://evil.example/"), true],
    ["an unknown page to the LAN", sub("http://192.168.1.1/", null), true],
    ["a private frame inside a public top frame", sub("http://192.168.1.1/x", "http://192.168.1.1/", "https://evil.example/"), true],
    ["a private page to the LAN", sub("http://192.168.1.1/api", "http://192.168.1.1/"), false],
    ["a .lan page to its own name", sub("http://nas.lan/api", "http://nas.lan/"), false],
    ["a public page to a public name", sub("https://example.com/a.js", "https://evil.example/"), false],
    ["a failed resolution (fails closed)", sub("https://broken.example/", "https://evil.example/"), true],
    ["a public page to this machine's own prefix", sub("http://203.0.113.9/", "https://evil.example/"), true],
    ["a public page to a name resolving into this machine's prefix", sub("http://inprefix.example/", "https://evil.example/"), true],
    ["a page in this machine's prefix to its neighbour", sub("http://203.0.113.9/api", "http://203.0.113.7/"), false],
    ["a public page to a name the owner opened", sub("http://nas.example/", "https://evil.example/"), true],
    ["a page the owner opened to the LAN", sub("http://10.0.0.9/api", "http://nas.example/"), false],
    ["a main frame to a private literal (own network by name)", { url: "http://127.0.0.1/", resourceType: "mainFrame", frame: null }, false],
    ["a main frame to a public name", { url: "https://example.com/", resourceType: "mainFrame", frame: null }, false],
    ["a main frame to a public name resolving private", { url: "http://rebind.example/", resourceType: "mainFrame", frame: null }, true],
    ["a main frame to a name the owner opened", { url: "http://nas.example/", resourceType: "mainFrame", frame: null }, false],
    ["a non-network scheme", sub("data:text/plain,x", "https://evil.example/"), false],
  ];
  for (const [name, details, cancel] of cases) {
    it(`${cancel ? "cancels" : "lets through"} ${name}`, async () => {
      const { ses } = await open({ resolveHost, ownerHosts: ["nas.example"] });
      assert.deepEqual(await decide(ses, details), { cancel });
    });
  }

  it("treats a frame that throws on read as unknown", async () => {
    const { ses } = await open({ resolveHost });
    const details = { url: "http://10.0.0.1/", resourceType: "image", frame: { get url() { throw new Error("destroyed"); } } };
    assert.deepEqual(await decide(ses, details), { cancel: true });
  });
});

describe("the main-frame refusal (BM1)", () => {
  const resolveHost = async (host) => {
    if (host === "broken.example") throw new Error("ENOTFOUND");
    return { endpoints: (dns[host] || []).map((address) => ({ address })) };
  };

  it("WR-10: the filter remembers each top-frame request's method for the retry judge", async () => {
    const { ses } = await open({ resolveHost });
    const webContents = { id: 9 };
    await decide(ses, { url: "https://example.com/pay", resourceType: "mainFrame", method: "POST", webContents });
    assert.equal(isRetryable(webContents, -101), false);
    await decide(ses, { url: "https://example.com/", resourceType: "mainFrame", method: "GET", webContents });
    assert.equal(isRetryable(webContents, -101), true);
    await decide(ses, { url: "https://example.com/api", resourceType: "xhr", method: "POST", webContents, frame: frame("https://example.com/") });
    assert.equal(isRetryable(webContents, -101), true, "a subresource does not change the page's method");
    assert.equal(isRetryable({ id: 10 }, -101), false, "a view no request was seen for is never asked again");
  });

  it("reports a cancelled main frame as a blocked private address", async () => {
    const problems = [];
    const { ses } = await open({ resolveHost, problems });
    const webContents = { id: 3 };
    assert.deepEqual(await decide(ses, { url: "http://rebind.example/", resourceType: "mainFrame", webContents }), { cancel: true });
    assert.deepEqual(problems, [{ contents: webContents, problem: { kind: "blocked", detail: "private-address" }, title: "" }]);
  });

  it("still cancels a main frame whose name did not resolve, but reports it as a failed lookup", async () => {
    const problems = [];
    const { ses } = await open({ resolveHost, problems });
    const webContents = { id: 5 };
    assert.deepEqual(await decide(ses, { url: "http://broken.example/", resourceType: "mainFrame", webContents }), { cancel: true });
    assert.deepEqual(problems, [{ contents: webContents, asked: "http://broken.example/", problem: { kind: "failed", detail: "ERR_NAME_NOT_RESOLVED", code: -105, retryable: false }, title: "" }]);
    await decide(ses, { url: "http://broken.example/", resourceType: "mainFrame", method: "GET", webContents });
    assert.equal(problems.at(-1).problem.retryable, true, "a GET whose name was lost may be asked again");
  });

  it("reports nothing when a subresource is cancelled", async () => {
    const problems = [];
    const { ses } = await open({ resolveHost, problems });
    await decide(ses, { ...sub("http://10.0.0.1/", "https://evil.example/"), webContents: { id: 3 } });
    assert.deepEqual(problems, []);
  });
});

describe("the response filter on the connected address (BM1)", () => {
  const response = (fields) => ({ resourceType: "xhr", frame: frame("https://evil.example/"), ...fields });
  const cases = [
    ["a public page whose public name connected to a private ip", response({ url: "https://example.com/", ip: "10.0.0.5" }), true],
    ["a public page whose name connected inside this machine's prefix", response({ url: "https://example.com/", ip: "203.0.113.9" }), true],
    ["a public page whose name connected to ::1", response({ url: "https://example.com/", ip: "::1" }), true],
    ["a public page connected to a public ip", response({ url: "https://example.com/", ip: "93.184.216.34" }), false],
    ["a response without an ip", response({ url: "https://example.com/" }), false],
    ["a request to a name the owner opened", response({ url: "http://nas.example/", ip: "10.0.0.5" }), false],
    ["a request from a page on the owner's network", response({ url: "https://example.com/", ip: "10.0.0.5", frame: frame("http://nas.lan/") }), false],
  ];
  for (const [name, details, cancel] of cases) {
    it(`${cancel ? "withholds" : "passes"} ${name}`, async () => {
      const resolveHost = async (host) => ({ endpoints: (dns[host] || []).map((address) => ({ address })) });
      const { ses } = await open({ resolveHost, ownerHosts: ["nas.example"] });
      assert.deepEqual(answer(ses, details), cancel ? { cancel: true } : {});
    });
  }

  it("reports a withheld main frame as a blocked private address", async () => {
    const problems = [];
    const { ses } = await open({ problems });
    const webContents = { id: 4 };
    assert.deepEqual(answer(ses, { url: "https://example.com/", ip: "192.168.1.1", resourceType: "mainFrame", frame: null, webContents }), { cancel: true });
    assert.deepEqual(problems, [{ contents: webContents, problem: { kind: "blocked", detail: "private-address" }, title: "" }]);
  });
});
