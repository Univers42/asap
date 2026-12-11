// Where an attached database lives, read from its address (Systems & data P1, DESIGN §2). Pure:
// no DNS and no I/O, so it runs in main and only the label reaches the page; the page never sees
// a host (F10). Display and grouping only: trust stays in trustsLocalSqlServerCertificate (F3).
// Caveat: a DNS name reads `named` even when it resolves to loopback or the LAN (under-reports;
// resolving costs I/O and exposes hosts). 100.64/10 is also ISP carrier-grade NAT (over-reports
// `tailnet`). Without Docker's answer a published port reads `loopback`. 127.0.0.2 shows
// `loopback` here but is remote for trust (ADR 0095:28), on purpose. A record with `via` reads
// `unknown`: P1 builds no tunnel, and its host names the far side, not this computer's view.
// 0.0.0.0 and `::` (the unspecified addresses) read `public`, though most systems dial this
// computer for them (over-reports; display only, so no trust follows from it).
import { BlockList, isIP } from "node:net";

export const REACHES = Object.freeze(["file", "loopback", "docker-published", "lan", "tailnet",
  "link-local", "public", "named", "unknown", "tunnel-ssh", "tunnel-kube"]);

function subnets(list) {
  const block = new BlockList();
  for (const [address, prefix] of list) block.addSubnet(address, prefix, isIP(address) === 6 ? "ipv6" : "ipv4");
  return block;
}

// First match wins, so the Tailscale /48 is read before the fc00::/7 it sits inside. BlockList
// matches an IPv4-mapped IPv6 address (::ffff:10.0.0.1) against the IPv4 subnets.
const RANGES = [
  ["loopback", subnets([["127.0.0.0", 8], ["::1", 128]])],
  ["tailnet", subnets([["100.64.0.0", 10], ["fd7a:115c:a1e0::", 48]])],
  ["lan", subnets([["10.0.0.0", 8], ["172.16.0.0", 12], ["192.168.0.0", 16], ["fc00::", 7]])],
  ["link-local", subnets([["169.254.0.0", 16], ["fe80::", 10]])],
];
const LABEL = /^(?!-)[a-z0-9-]{1,63}(?<!-)$/;

function isName(host) {
  const labels = host.split(".");
  return host.length <= 253 && labels.every((l) => LABEL.test(l)) && !/^\d+$/.test(labels.at(-1));
}

// The port after the last "@" of the DSN's authority; mountDsn always writes one.
function dsnPort(dsn) {
  const authority = String(dsn ?? "").replace(/^[a-z]+:\/\//i, "").split("/")[0];
  const port = /:(\d{1,5})$/.exec(authority.slice(authority.lastIndexOf("@") + 1));
  return port ? Number(port[1]) : null;
}

function loopbackReach(mount, published) {
  return published?.has(dsnPort(mount.dsn)) ? "docker-published" : "loopback";
}

function addressReach(ip, mount, published) {
  const range = RANGES.find(([, block]) => block.check(ip, isIP(ip) === 6 ? "ipv6" : "ipv4"));
  if (range?.[0] === "loopback") return loopbackReach(mount, published);
  return range ? range[0] : "public";
}

// One spelling per host for comparing two of them: "[FD12::7]" and "fd12::7" are one host.
export function bareHost(host) {
  const typed = String(host ?? "").trim().toLowerCase();
  return /^\[.*\]$/.test(typed) ? typed.slice(1, -1) : typed;
}

export function classifyReach(mount, publishedPorts) {
  if (mount.engine === "sqlite") return "file";
  if (mount.via) return "unknown";
  const bracketed = String(mount.host ?? "").trim().startsWith("[");
  const host = bareHost(mount.host);
  const family = isIP(host);
  if (family && !(bracketed && family === 4)) return addressReach(host, mount, publishedPorts);
  if (family || bracketed || !isName(host)) return "unknown";
  if (host === "localhost") return loopbackReach(mount, publishedPorts);
  return host.endsWith(".ts.net") ? "tailnet" : "named";
}
