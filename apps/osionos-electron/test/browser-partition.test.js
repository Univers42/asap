"use strict";
// The web tab's partition (ADR 0109): refuse-all handlers, LAN off the system proxy and the
// public-to-private request filter, against a fake session (electron is not installed here).

const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const { openPartition, PARTITION } = require("../desktop-browser-partition");

function fakeSession(proxy = "DIRECT") {
  const ses = {
    handlers: {}, events: {}, proxies: [], spell: true,
    setPermissionRequestHandler: (fn) => { ses.handlers.request = fn; },
    setPermissionCheckHandler: (fn) => { ses.handlers.check = fn; },
    setDevicePermissionHandler: (fn) => { ses.handlers.device = fn; },
    setSpellCheckerEnabled: (on) => { ses.spell = on; },
    on: (name, fn) => { ses.events[name] = fn; },
    resolveProxy: async () => proxy,
    setProxy: async (config) => { ses.proxies.push(config); },
    webRequest: { onBeforeRequest: (fn) => { ses.handlers.beforeRequest = fn; } },
  };
  return ses;
}

async function open({ proxy, resolveHost = async () => ({ endpoints: [] }), problems = [] } = {}) {
  const ses = fakeSession(proxy);
  const asked = [];
  const session = { fromPartition: (name) => { asked.push(name); return ses; } };
  const got = await openPartition({ session, resolveHost, onProblem: (contents, problem) => problems.push({ contents, problem }) });
  return { ses, got, asked };
}

const decide = (ses, details) => new Promise((resolve) => ses.handlers.beforeRequest(details, resolve));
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

describe("the public-to-private request filter (BM1)", () => {
  const dns = { "rebind.example": ["10.0.0.5"], "both.example": ["93.184.216.34", "127.0.0.1"], "example.com": ["93.184.216.34"], "v6.example": ["::1"] };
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
    ["a failed resolution", sub("https://broken.example/", "https://evil.example/"), false],
    ["the main frame (the navigation handlers judge it)", { url: "http://127.0.0.1/", resourceType: "mainFrame", frame: null }, false],
    ["a non-network scheme", sub("data:text/plain,x", "https://evil.example/"), false],
  ];
  for (const [name, details, cancel] of cases) {
    it(`${cancel ? "cancels" : "lets through"} ${name}`, async () => {
      const { ses } = await open({ resolveHost });
      assert.deepEqual(await decide(ses, details), { cancel });
    });
  }

  it("treats a frame that throws on read as unknown", async () => {
    const { ses } = await open({ resolveHost });
    const details = { url: "http://10.0.0.1/", resourceType: "image", frame: { get url() { throw new Error("destroyed"); } } };
    assert.deepEqual(await decide(ses, details), { cancel: true });
  });
});
