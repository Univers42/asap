"use strict";
// Where an attached database lives, read from its address alone (Systems & data P1, DESIGN §2
// "Classification"): a label for display and grouping, never a trust decision (F3).
const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const { trustsLocalSqlServerCertificate } = require("../desktop-mounts");

const load = () => import(pathToFileURL(path.join(__dirname, "..", "native", "reach.mjs")).href);

// The host as each attach path stores it: the form path keeps what was typed ("::1"), the
// connection-string path keeps URL.hostname ("[::1]").
function pg(host, port = 5432) {
  const inDsn = host.includes(":") && !host.startsWith("[") ? `[${host}]` : host;
  return { engine: "postgresql", host, dsn: `postgres://app:s3cret@${inDsn}:${port}/shop` };
}

const TABLE = [
  ["a SQLite file", { engine: "sqlite", dsn: "/home/me/shop.db" }, "file"],
  ["a SQLite file on Windows", { engine: "sqlite", dsn: "C:\\data\\shop.db" }, "file"],
  ["127.0.0.1", pg("127.0.0.1"), "loopback"],
  ["the rest of 127/8", pg("127.0.0.2"), "loopback"],
  ["localhost", pg("localhost"), "loopback"],
  ["localhost in capitals", pg("LocalHost"), "loopback"],
  ["::1 from the connection string", pg("[::1]"), "loopback"],
  ["::1 as typed in the form", pg("::1"), "loopback"],
  ["::1 written out in full", pg("0:0:0:0:0:0:0:1"), "loopback"],
  ["an IPv4-mapped loopback", pg("[::ffff:127.0.0.1]"), "loopback"],
  ["a published loopback port", pg("127.0.0.1", 15432), "docker-published", new Set([15432])],
  ["a published port on [::1]", pg("[::1]", 15432), "docker-published", new Set([15432])],
  ["a loopback port Docker does not publish", pg("127.0.0.1", 5432), "loopback", new Set([15432])],
  ["a published port on a LAN host", pg("192.168.1.20", 15432), "lan", new Set([15432])],
  ["Tailscale IPv4 (100.64/10)", pg("100.101.102.103"), "tailnet"],
  ["Tailscale IPv6 (fd7a:115c:a1e0::/48)", pg("[fd7a:115c:a1e0::1]"), "tailnet"],
  ["a MagicDNS name", pg("db.tail1234.ts.net"), "tailnet"],
  ["10/8", pg("10.0.0.5"), "lan"],
  ["the top of 172.16/12", pg("172.31.255.1"), "lan"],
  ["just past 172.16/12", pg("172.32.0.1"), "public"],
  ["192.168/16", pg("192.168.1.20"), "lan"],
  ["an IPv6 unique-local address", pg("fd12:3456::1"), "lan"],
  ["an IPv4-mapped LAN address", pg("[::ffff:192.168.1.2]"), "lan"],
  ["169.254/16", pg("169.254.10.1"), "link-local"],
  ["fe80::/10", pg("[FE80::1]"), "link-local"],
  ["a public IPv4", pg("8.8.8.8"), "public"],
  ["a public IPv6", pg("[2606:4700::1111]"), "public"],
  // Ruling systems-p1 S11: the unspecified addresses dial this computer, yet read public.
  ["0.0.0.0", pg("0.0.0.0"), "public"],
  ["the IPv6 unspecified address", pg("[::]"), "public"],
  ["the IPv6 unspecified address as typed", pg("::"), "public"],
  ["a DNS name", pg("db.example.com"), "named"],
  ["a single-label name (a compose service)", pg("postgres"), "named"],
  ["a name in capitals", pg("DB.Example.COM"), "named"],
  ["no host (a mount stored before 0.6.2)", { engine: "mysql", dsn: "mysql://u:p@db:3306/x" }, "unknown"],
  ["a blank host", pg("  "), "unknown"],
  ["an octet over 255", pg("999.1.1.1"), "unknown"],
  ["a space in the name", pg("db host"), "unknown"],
  ["an empty label", pg("a..b"), "unknown"],
  ["a label starting with a hyphen", pg("-db.example.com"), "unknown"],
  ["brackets around a name", pg("[db.example.com]"), "unknown"],
  ["broken IPv6", pg("[zz::1]"), "unknown"],
  ["an IPv4 address in brackets", pg("[10.0.0.1]"), "unknown"],
  ["a tunnelled mount (P1 builds no tunnel)", { ...pg("127.0.0.1"), via: { kind: "ssh", systemId: "x", targetHost: "127.0.0.1", targetPort: 5432 } }, "unknown"],
];

describe("classifyReach", () => {
  for (const [name, mount, reach, published] of TABLE) {
    it(`${name} reads ${reach}`, async () => {
      const { classifyReach } = await load();
      assert.equal(classifyReach(mount, published), reach);
    });
  }

  it("every label but the tunnels is produced by the table above", async () => {
    const { REACHES } = await load();
    const produced = new Set(TABLE.map(([, , reach]) => reach));
    assert.deepEqual(REACHES.filter((r) => !produced.has(r)), ["tunnel-ssh", "tunnel-kube"]);
  });

  it("leaves the record as it found it", async () => {
    const { classifyReach } = await load();
    const mount = Object.freeze(pg("[::1]", 15432));
    assert.equal(classifyReach(mount, new Set([15432])), "docker-published");
  });

  it("names the unspecified addresses in its Caveat, since it labels them public", () => {
    const source = require("node:fs").readFileSync(path.join(__dirname, "..", "native", "reach.mjs"), "utf8");
    const caveat = source.slice(source.indexOf("// Caveat:"), source.indexOf("\nimport"));
    assert.match(caveat, /0\.0\.0\.0/);
    assert.match(caveat, /`::`/);
  });

  it("does not move trust: 127.0.0.2 reads loopback yet its SQL Server stays verified", async () => {
    const { classifyReach } = await load();
    const mount = { engine: "mssql", host: "127.0.0.2", dsn: "mssql://sa:pw@127.0.0.2:1433/x" };
    assert.equal(classifyReach(mount), "loopback");
    assert.equal(trustsLocalSqlServerCertificate([mount]), false);
  });
});
