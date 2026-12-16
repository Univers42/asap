"use strict";
// What one app's views may reach (desktop-app-network.js, ruling apps-os AO33): one test per
// clause, then the attacks the ruling names. Pure: a table of names stands in for the resolver.

const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const { createEndpointNetwork, originOf } = require("../desktop-app-network");
const { createOwnNetwork } = require("../desktop-browser-network");
const { endpoint, CLASS_OF, classesOf } = require("./support/app-views-world");

const APP = "http://192.168.1.5:3000";
const PAGE = { url: `${APP}/home`, top: { url: `${APP}/home` } };

function rule({ endpoints = [endpoint(`${APP}/`, "lan")], hosts = {}, ownPorts = () => [], pinned = {}, interfaces = {} } = {}) {
  const table = { "192.168.1.5": ["192.168.1.5"], "192.168.1.1": ["192.168.1.1"], "127.0.0.1": ["127.0.0.1"], "idp.example": ["93.184.216.34"], "cdn.example": ["93.184.216.35"], ...hosts };
  const resolveHost = async (host) => {
    if (!(host in table)) throw new Error("ERR_NAME_NOT_RESOLVED");
    return { endpoints: table[host].map((address) => ({ address })) };
  };
  const reports = [];
  const pins = new Map(Object.entries(pinned));
  const network = createEndpointNetwork({
    endpoints, classOf: CLASS_OF, classesOf, ownPorts,
    resolve: async (host) => (await resolveHost(host)).endpoints.map((at) => at.address),
    pin: { get: (at) => pins.get(at.id), set: (at, word) => pins.set(at.id, word) },
    base: createOwnNetwork({ resolveHost, networkInterfaces: () => interfaces }),
    onReport: (_contents, patch) => reports.push(patch.problem.detail),
  });
  const page = (url) => network.cancels({ url, resourceType: "mainFrame", webContents: {} });
  const asked = (url, frame = PAGE, resourceType = "xhr") => network.cancels({ url, resourceType, frame });
  return { network, reports, pins, table, page, asked };
}

describe("an app's network rule (AO33)", () => {
  it("(a) reaches a private address only at the app's recorded origin: scheme, host and port", async () => {
    const r = rule();
    assert.equal(await r.page(`${APP}/home`), false);
    assert.equal(await r.page("http://192.168.1.5:8080/"), true, "the same machine, another port");
    assert.equal(await r.page("https://192.168.1.5:3000/"), true, "the same port, another scheme");
    assert.equal(await r.page("http://192.168.1.1/"), true, "the router beside it");
    assert.equal(await r.page("http://127.0.0.1:5432/"), true, "this computer");
    assert.deepEqual(r.reports, ["private-address", "private-address", "private-address", "private-address"]);
    assert.equal(await r.page("https://idp.example/login"), false, "a public page is any browser's business");
  });

  it("(b) answers a subresource only when the asking frame and the top frame are the app's own", async () => {
    const r = rule();
    assert.equal(await r.asked(`${APP}/api/me`), false);
    assert.equal(await r.asked(`${APP}/frame`, PAGE, "subFrame"), false);
    assert.equal(await r.asked("ws://192.168.1.5:3000/live"), false, "a socket of the app is the app");
    const strangerInside = { url: "https://cdn.example/ad.html", top: { url: `${APP}/home` } };
    assert.equal(await r.asked(`${APP}/api/me`, strangerInside), true, "a public frame inside the app");
    const insideStranger = { url: `${APP}/widget`, top: { url: "https://idp.example/" } };
    assert.equal(await r.asked(`${APP}/api/me`, insideStranger), true, "the app framed by a public page");
    assert.equal(await r.asked(`${APP}/api/me`, null), true, "an asker that is gone counts as a stranger");
    assert.equal(await r.asked("http://192.168.1.1/admin"), true, "the app's own page asks the router: refused, unlike the web tab");
    assert.equal(await r.asked("http://127.0.0.1:4000/api"), true, "the app's own page asks this computer");
    assert.equal(await r.asked("https://cdn.example/app.css"), false);
    assert.equal(await r.asked("data:text/plain,hi"), false, "no network, nothing to judge");
  });

  it("(c) checks where a name resolves on every page load, and trusts the first answer of a name once", async () => {
    const named = endpoint("https://crm.corp.example/", "named");
    const r = rule({ endpoints: [named], hosts: { "crm.corp.example": ["10.0.0.7"] } });
    assert.equal(await r.page("https://crm.corp.example/"), false);
    assert.equal(r.pins.get("e1"), "lan", "the first load pins the class");
    r.table["crm.corp.example"] = ["93.184.216.34"];
    assert.equal(await r.page("https://crm.corp.example/"), true, "the name now answers from the internet");
    assert.deepEqual(r.reports, ["address-changed"]);
    r.table["crm.corp.example"] = ["10.0.0.7", "93.184.216.34"];
    assert.equal(await r.page("https://crm.corp.example/"), true, "one address in each is another class word");
    delete r.table["crm.corp.example"];
    assert.equal(await r.page("https://crm.corp.example/"), true);
    assert.equal(r.reports.at(-1), "ERR_NAME_NOT_RESOLVED");
  });

  it("(c) withholds an answer that came from another class of address than the one recorded", () => {
    const r = rule({ endpoints: [endpoint(`${APP}/`, "lan"), endpoint("https://app.example/", "public", "e2")] });
    const answer = (url, ip, resourceType = "mainFrame") => r.network.withholds({ url, ip, resourceType, webContents: {} });
    assert.equal(answer(`${APP}/`, "192.168.1.5"), false);
    assert.equal(answer(`${APP}/`, "93.184.216.34"), true);
    assert.equal(answer("https://app.example/", "93.184.216.34"), false);
    assert.equal(answer("https://app.example/", "192.168.1.9"), true, "a public app answered from the LAN");
    assert.equal(answer("https://cdn.example/x.js", "10.0.0.3", "script"), true, "a public name answered from the LAN");
    assert.equal(answer("https://cdn.example/x.js", "0.0.0.0", "script"), true);
    assert.equal(answer("https://cdn.example/x.js", undefined, "script"), false, "no address, nothing to compare");
    assert.deepEqual(r.reports, ["address-changed", "address-changed"], "only a page's own load is reported");
  });

  it("(d) grants nothing for having been opened: a move to another private address is refused, wherever it starts", () => {
    const { network } = rule();
    assert.equal(network.mayMove(`${APP}/`, "http://192.168.1.1/"), false);
    assert.equal(network.mayMove(`${APP}/`, "http://nas.local/"), false);
    assert.equal(network.mayMove(`${APP}/`, "http://localhost:8080/"), false);
    assert.equal(network.mayMove(`${APP}/`, `${APP}/settings`), true);
    assert.equal(network.mayMove(`${APP}/`, "https://idp.example/login"), true);
    assert.equal(network.mayMove(`${APP}/`, "file:///etc/passwd"), false);
  });

  it("a sign-in round trip: the public page gets nothing private, the return to the app is a page load", async () => {
    const r = rule();
    assert.equal(r.network.mayMove(`${APP}/login`, "https://idp.example/authorize"), true);
    assert.equal(await r.page("https://idp.example/authorize"), false);
    const idp = { url: "https://idp.example/authorize", top: { url: "https://idp.example/authorize" } };
    assert.equal(await r.asked(`${APP}/api/session`, idp), true);
    assert.equal(await r.asked("http://192.168.1.1/", idp, "image"), true);
    assert.equal(r.network.mayMove("https://idp.example/authorize", `${APP}/callback?code=1`), true);
    assert.equal(await r.page(`${APP}/callback?code=1`), false);
  });

  it("a public name that turns private between two loads (rebinding) is refused on the second", async () => {
    const r = rule({ hosts: { "evil.example": ["93.184.216.40"] } });
    assert.equal(await r.page("https://evil.example/"), false);
    r.table["evil.example"] = ["192.168.1.1"];
    assert.equal(await r.page("https://evil.example/"), true);
    assert.equal(await r.asked("https://evil.example/pixel", PAGE, "image"), true);
    assert.equal(r.reports.at(-1), "private-address");
  });

  it("a public catalogue app has no private target at all", async () => {
    const r = rule({ endpoints: [endpoint("https://app.example/", "public")], hosts: { "app.example": ["93.184.216.50"] } });
    const own = { url: "https://app.example/", top: { url: "https://app.example/" } };
    assert.equal(await r.page("https://app.example/"), false);
    assert.equal(await r.asked("https://app.example/api", own), false);
    assert.equal(await r.asked("http://192.168.1.1/", own), true);
    assert.equal(await r.asked("http://127.0.0.1:3000/", own), true);
    r.table["app.example"] = ["192.168.1.77"];
    assert.equal(await r.page("https://app.example/"), true);
    assert.equal(await r.asked("https://app.example/api", own), true);
  });

  it("never opens a port this program itself listens on, by address or by name (AO15)", async () => {
    let own = [4010];
    const local = endpoint("http://127.0.0.1:4010/", "loopback");
    const byName = endpoint("http://me.test:4010/", "named", "e2");
    const r = rule({ endpoints: [local, byName], hosts: { "me.test": ["127.0.0.1"] }, ownPorts: () => own });
    assert.equal(await r.page("http://127.0.0.1:4010/"), true);
    assert.equal(await r.page("http://me.test:4010/"), true);
    own = [];
    assert.equal(await r.page("http://127.0.0.1:4010/"), false, "the set is read at each load");
  });

  it("places a second recorded address before anything is sent to it", async () => {
    const api = endpoint("https://api.corp.example/", "named", "e2");
    const r = rule({ endpoints: [endpoint(`${APP}/`, "lan"), api], hosts: { "api.corp.example": ["10.0.0.9"] } });
    assert.equal(await r.asked("https://api.corp.example/v1"), false);
    assert.equal(r.pins.get("e2"), "lan");
    assert.equal(await r.asked("https://api.corp.example/v1", { url: "https://cdn.example/", top: { url: "https://cdn.example/" } }), true);
  });

  it("refuses an app recorded on the internet that answers from the owner's own prefix", async () => {
    const home = "2001:db8:1:2::50";
    const r = rule({
      endpoints: [endpoint("https://app.example/", "named")], hosts: { "app.example": ["93.184.216.50"] },
      interfaces: { eth0: [{ cidr: "2001:db8:1:2::10/64" }] },
    });
    const own = { url: "https://app.example/", top: { url: "https://app.example/" } };
    const answer = (ip, resourceType = "xhr") => r.network.withholds({ url: "https://app.example/api", ip, resourceType, webContents: {} });
    assert.equal(await r.page("https://app.example/"), false);
    assert.equal(r.pins.get("e1"), "public");
    r.table["app.example"] = [home];
    assert.equal(await r.page("https://app.example/"), true, "its class word still reads public");
    assert.equal(r.reports.at(-1), "private-address");
    assert.equal(await r.asked("https://app.example/api", own), true);
    assert.equal(answer(home), true, "an answer that slipped past the resolver is not kept");
    assert.equal(answer(home, "mainFrame"), true);
    assert.equal(answer("93.184.216.51"), false);
  });

  it("a public app moves between public addresses freely", () => {
    const r = rule({ endpoints: [endpoint("https://app.example/", "public")] });
    const view = {};
    for (const ip of ["93.184.216.50", "93.184.216.51", "93.184.216.50"]) {
      assert.equal(r.network.withholds({ url: "https://app.example/x", ip, resourceType: "xhr", webContents: view }), false, ip);
    }
  });

  it("never lets one address of an app reach a port this program listens on through another (AO15)", async () => {
    let own = [4010];
    const r = rule({ endpoints: [endpoint(`${APP}/`, "lan"), endpoint("http://127.0.0.1:4010/", "loopback", "e2")], ownPorts: () => own });
    assert.equal(await r.asked("http://127.0.0.1:4010/api"), true, "a fetch from the app's own page");
    assert.equal(await r.asked("ws://127.0.0.1:4010/live"), true);
    assert.equal(await r.asked("http://127.0.0.1:4010/frame", PAGE, "subFrame"), true);
    assert.equal(r.network.withholds({ url: "http://127.0.0.1:4010/api", ip: "127.0.0.1", resourceType: "xhr", webContents: {} }), true);
    own = [];
    assert.equal(await r.asked("http://127.0.0.1:4010/api"), false);
    assert.equal(r.network.withholds({ url: "http://127.0.0.1:4010/api", ip: "127.0.0.1", resourceType: "xhr", webContents: {} }), false);
  });

  it("a page that is not the app's cannot place a name that was never loaded", async () => {
    const api = endpoint("https://api.corp.example/", "named", "e2");
    const r = rule({ endpoints: [endpoint(`${APP}/`, "lan"), api], hosts: { "api.corp.example": ["93.184.216.60"] } });
    const stranger = { url: "https://cdn.example/", top: { url: "https://cdn.example/" } };
    assert.equal(await r.asked("https://api.corp.example/v1", stranger), true);
    assert.equal(r.pins.get("e2"), undefined, "nothing was recorded");
    assert.equal(await r.asked("https://api.corp.example/v1"), false);
    assert.equal(r.pins.get("e2"), "public");
    assert.equal(await r.asked("https://api.corp.example/v1", stranger), false, "a public address of the app is anyone's to ask");
  });

  it("places every request to one of the app's addresses again, not only its pages", async () => {
    const r = rule({ endpoints: [endpoint("https://crm.corp.example/", "named")], hosts: { "crm.corp.example": ["10.0.0.7"] } });
    const own = { url: "https://crm.corp.example/", top: { url: "https://crm.corp.example/" } };
    assert.equal(await r.page("https://crm.corp.example/"), false);
    r.table["crm.corp.example"] = ["127.0.0.1"];
    assert.equal(await r.asked("https://crm.corp.example/api", own), true, "the name now answers from this computer");
    delete r.table["crm.corp.example"];
    assert.equal(await r.asked("https://crm.corp.example/api", own), true);
  });

  it("reads an origin the way an address is recorded", () => {
    assert.equal(originOf("http://192.168.1.5:3000/a?b#c"), APP);
    assert.equal(originOf("wss://app.example:443/live"), "https://app.example");
    assert.equal(originOf("ws://[::1]:8080/"), "http://[::1]:8080");
    for (const url of ["file:///x", "data:text/plain,x", "not a url", "", null]) assert.equal(originOf(url), null, String(url));
  });
});
