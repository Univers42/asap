"use strict";
// System → App → databases, derived on every read (Systems & data P1, DESIGN §2 "Rules"): a
// mount names its system only when the owner picked one; otherwise its address decides. No
// group ever carries a host (F10).
const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const { pathToFileURL } = require("node:url");

const load = () => import(pathToFileURL(path.join(__dirname, "..", "native", "systemGroups.mjs")).href);

const NAS = { id: "aaaaaaaa-0000-4000-8000-000000000001", kind: "address", label: "NAS", address: { host: "[FD12::7]" }, sources: [], createdAt: "2026-12-11T00:00:00.000Z" };
const VPS = { id: "aaaaaaaa-0000-4000-8000-000000000002", kind: "address", label: "VPS", address: { host: "203.0.113.9" }, sources: [], createdAt: "2026-12-11T00:00:00.000Z" };
const LOCAL = { id: "local", label: "This computer", kind: "local" };
const face = ({ id, label, kind }) => ({ id, label, kind });

function db(n, host, extra = {}) {
  const id = `00000000-0000-4000-8000-0000000000${String(n).padStart(2, "0")}`;
  if (host === null) return { id, engine: "sqlite", label: `DB ${n}`, dsn: `/data/${n}.db`, ...extra };
  const inDsn = host.includes(":") && !host.startsWith("[") ? `[${host}]` : host;
  return { id, engine: "postgresql", label: `DB ${n}`, dsn: `postgres://app:s3cret@${inDsn}:5432/x`, host, ...extra };
}
const ids = (group) => group.apps.map((a) => [a.app, a.mounts.map((m) => m.label)]);

describe("groupMounts", () => {
  it("with nothing attached, This computer is still there", async () => {
    const { groupMounts } = await load();
    assert.deepEqual(groupMounts([], []), [{ system: LOCAL, apps: [] }]);
  });

  it("a file, a loopback address and a published port all live on This computer, in order", async () => {
    const { groupMounts } = await load();
    const groups = groupMounts([db(1, null), db(2, "localhost"), db(3, "::1")], [], new Set([5432]));
    assert.equal(groups.length, 1);
    assert.deepEqual(ids(groups[0]), [[null, ["DB 1", "DB 2", "DB 3"]]]);
  });

  it("an unpicked mount joins the stored system with its host, however the host was written", async () => {
    const { groupMounts } = await load();
    const groups = groupMounts([db(1, "fd12::7"), db(2, "203.0.113.9")], [NAS, VPS]);
    assert.deepEqual(groups.map((g) => g.system), [LOCAL, face(NAS), face(VPS)]);
    assert.deepEqual(ids(groups[1]), [[null, ["DB 1"]]]);
    assert.deepEqual(ids(groups[2]), [[null, ["DB 2"]]]);
  });

  it("the owner's pick wins over the address, and a pick of a deleted system falls back to it", async () => {
    const { groupMounts } = await load();
    const groups = groupMounts([
      db(1, "127.0.0.1", { systemId: NAS.id }),
      db(2, "203.0.113.9", { systemId: "local" }),
      db(3, "203.0.113.9", { systemId: "bbbbbbbb-0000-4000-8000-000000000009" }),
    ], [NAS, VPS]);
    assert.deepEqual(groups.map((g) => [g.system.id, g.apps.flatMap((a) => a.mounts.map((m) => m.label))]),
      [["local", ["DB 2"]], [NAS.id, ["DB 1"]], [VPS.id, ["DB 3"]]]);
  });

  it("hosts no system claims become numbered servers that name no host", async () => {
    const { groupMounts } = await load();
    const mounts = [db(1, "10.0.0.5"), db(2, "db.example.com"), db(3, "10.0.0.5"), db(4, "DB.example.com")];
    const groups = groupMounts(mounts, []);
    assert.deepEqual(groups.map((g) => g.system), [LOCAL,
      { id: `derived:${mounts[0].id}`, label: "Server 1", kind: "address" },
      { id: `derived:${mounts[1].id}`, label: "Server 2", kind: "address" }]);
    assert.deepEqual(groups.slice(1).map(ids), [[[null, ["DB 1", "DB 3"]]], [[null, ["DB 2", "DB 4"]]]]);
    assert.doesNotMatch(JSON.stringify(groups.map((g) => g.system)), /10\.0\.0\.5|example/i);
  });

  it("a mount with no host (stored before 0.6.2) is unsorted rather than guessed", async () => {
    const { groupMounts } = await load();
    const old = { id: "00000000-0000-4000-8000-000000000001", engine: "mysql", label: "Old", dsn: "mysql://u:p@db:3306/x" };
    const groups = groupMounts([old], []);
    assert.deepEqual(groups[1].system, { id: "unsorted", label: "Unsorted", kind: "address" });
  });

  it("only native and manual apps group; other kinds wait for their sources", async () => {
    const { groupMounts } = await load();
    const groups = groupMounts([
      db(1, "localhost", { app: { kind: "manual", name: "Shop" } }),
      db(2, "localhost"),
      db(3, "localhost", { app: { kind: "native", name: "postgres" } }),
      db(4, "localhost", { app: { kind: "manual", name: "Shop" } }),
      db(5, "localhost", { app: { kind: "compose", name: "stack" } }),
      db(6, "localhost", { app: { kind: "manual", name: "" } }),
    ], []);
    assert.deepEqual(ids(groups[0]), [
      [{ kind: "manual", name: "Shop" }, ["DB 1", "DB 4"]],
      [null, ["DB 2", "DB 5", "DB 6"]],
      [{ kind: "native", name: "postgres" }, ["DB 3"]],
    ]);
  });

  it("stored systems with nothing in them still get a card, after This computer", async () => {
    const { groupMounts } = await load();
    assert.deepEqual(groupMounts([db(1, "10.0.0.5")], [VPS, NAS]).map((g) => g.system.label),
      ["This computer", "VPS", "NAS", "Server 1"]);
  });
});

describe("placeMounts", () => {
  it("answers system, app and reach for each mount, in the mounts' order", async () => {
    const { placeMounts } = await load();
    const places = placeMounts([db(1, "127.0.0.1"), db(2, "fd12::7", { app: { kind: "manual", name: "Files" } })], [NAS], new Set([5432]));
    assert.deepEqual(places, [
      { system: LOCAL, app: null, reach: "docker-published" },
      { system: face(NAS), app: { kind: "manual", name: "Files" }, reach: "lan" },
    ]);
  });
});
