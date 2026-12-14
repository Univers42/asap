"use strict";
// The one judge of the owner's own network (ADR 0109 BM1, BM2): literals and reserved suffixes,
// the names the owner opened, and this machine's own interface prefixes.

const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const { isInPrefix } = require("../desktop-browser-url");
const { createOwnNetwork, PREFIX_TTL_MS } = require("../desktop-browser-network");

describe("isInPrefix", () => {
  const cases = [
    ["192.168.1.7", "192.168.1.5/24", true],
    ["192.168.2.7", "192.168.1.5/24", false],
    ["203.0.113.9", "203.0.113.1/24", true],
    ["2001:db8:1:2::9", "2001:db8:1:2::1/64", true],
    ["[2001:db8:1:2::9]", "2001:db8:1:2::1/64", true],
    ["2001:db8:1:3::9", "2001:db8:1:2::1/64", false],
    ["203.0.113.9", "2001:db8::1/64", false],
    ["8.8.8.8", "10.0.0.1/0", false],
    ["10.0.0.1", "10.0.0.1/33", false],
    ["example.com", "10.0.0.1/8", false],
    ["10.0.0.1", "nonsense", false],
    ["10.0.0.1", null, false],
    [null, "10.0.0.1/8", false],
  ];
  for (const [address, cidr, expected] of cases) {
    it(`${address} in ${cidr} is ${expected}`, () => assert.equal(isInPrefix(address, cidr), expected));
  }
});

describe("createOwnNetwork", () => {
  const dns = { "nas.example": ["10.0.0.5"], "inprefix.example": ["203.0.113.9"], "example.com": ["93.184.216.34"] };
  const resolveHost = async (host) => {
    if (host === "broken.example") throw new Error("ENOTFOUND");
    return { endpoints: (dns[host] || []).map((address) => ({ address })) };
  };
  const interfaces = () => ({
    eth0: [{ family: "IPv4", address: "203.0.113.5", cidr: "203.0.113.5/24" }, { family: "IPv6", address: "2001:db8:1:2::5", cidr: "2001:db8:1:2::5/64" }],
    tun0: [{ family: "IPv4", address: "198.51.100.1", cidr: null }],
  });
  const make = (fields = {}) => createOwnNetwork({ resolveHost, networkInterfaces: interfaces, now: () => 0, ...fields });

  it("reads literals, reserved suffixes and this machine's prefixes as own network", () => {
    const network = make();
    for (const host of ["192.168.1.1", "nas.lan", "203.0.113.9", "[2001:db8:1:2::9]"]) assert.equal(network.isOwnNetwork(host), true, host);
    for (const host of ["example.com", "198.51.100.1", "[2001:db8:1:3::9]", null, ""]) assert.equal(network.isOwnNetwork(host), false, String(host));
  });

  it("reads a private or own-prefix address as private", () => {
    const network = make();
    for (const ip of ["10.0.0.1", "::1", "203.0.113.9", "2001:db8:1:2::9"]) assert.equal(network.isPrivateIp(ip), true, ip);
    assert.equal(network.isPrivateIp("93.184.216.34"), false);
  });

  it("judges a target private by its name or its answers, and a failed lookup as private", async () => {
    const network = make();
    for (const host of ["nas.lan", "nas.example", "inprefix.example", "broken.example"]) assert.equal(await network.isPrivateTarget(host), true, host);
    assert.equal(await network.isPrivateTarget("example.com"), false);
  });

  it("tells a name that did not resolve from a private one, so a typo is not reported as the LAN", async () => {
    const network = make();
    const kinds = {};
    for (const host of ["nas.lan", "nas.example", "broken.example", "example.com"]) kinds[host] = await network.targetKind(host);
    assert.deepEqual(kinds, { "nas.lan": "private", "nas.example": "private", "broken.example": "unresolved", "example.com": "public" });
  });

  it("keeps a name the owner opened when it resolves private, never a public or unknown one", async () => {
    const network = make();
    for (const host of ["nas.example", "example.com", "broken.example", "router.lan"]) await network.addOwnerHost(host);
    assert.equal(network.isOwnNetwork("nas.example"), true);
    assert.equal(network.isOwnNetwork("example.com"), false);
    assert.equal(network.isOwnNetwork("broken.example"), false);
  });

  it(`reads the interfaces again only after ${PREFIX_TTL_MS} ms`, () => {
    let clock = 0;
    let reads = 0;
    let cidr = "203.0.113.5/24";
    const network = make({ now: () => clock, networkInterfaces: () => { reads += 1; return { eth0: [{ cidr }] }; } });
    assert.equal(network.isOwnNetwork("203.0.113.9"), true);
    cidr = "198.51.100.5/24";
    clock = PREFIX_TTL_MS - 1;
    assert.equal(network.isOwnNetwork("198.51.100.9"), false);
    clock = PREFIX_TTL_MS;
    assert.equal(network.isOwnNetwork("198.51.100.9"), true);
    assert.equal(reads, 2);
  });

  it("treats an interface read that throws as no prefixes", () => {
    const network = make({ networkInterfaces: () => { throw new Error("EPERM"); } });
    assert.equal(network.isOwnNetwork("203.0.113.9"), false);
    assert.equal(network.isOwnNetwork("10.0.0.1"), true);
  });
});
