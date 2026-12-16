"use strict";

const { test, before } = require("node:test");
const assert = require("node:assert/strict");

let createProbeConsent;
before(async () => {
  ({ createProbeConsent } = await import("../native/probeConsent.mjs"));
});

const entry = { scope: "workspace:a", appId: "app", origin: "http://192.168.1.1", isPrivate: true };

function fixture(data = null) {
  let writes = 0;
  const open = () => createProbeConsent({
    read: () => data,
    write(value) {
      data = JSON.parse(JSON.stringify(value));
      writes++;
    },
  });
  return { ...open(), open, writes: () => writes };
}

test("public needs no grant, private needs one on this device even in userspace", () => {
  const s = fixture();
  assert.equal(s.allowedToProbe({ ...entry, isPrivate: false }), true);
  for (const scope of [entry.scope, "user:a"]) {
    const input = { ...entry, scope };
    assert.equal(s.allowedToProbe(input), false);
    s.grant(input);
    assert.equal(s.open().allowedToProbe(input), true);
    assert.equal(fixture().allowedToProbe(input), false);
  }
});

test("clearApp revokes all origins without crossing app or scope boundaries", () => {
  const s = fixture();
  const second = { ...entry, origin: "http://192.168.1.2" };
  const others = [{ ...entry, appId: "other" }, { ...entry, scope: "workspace:b" }];
  s.grant(entry);
  assert.equal(s.has(second), false);
  for (const input of [second, ...others]) s.grant(input);
  s.clearApp(entry);
  assert.equal(s.has(entry), false);
  assert.equal(s.has(second), false);
  for (const input of others) assert.equal(s.has(input), true);
});

test("invalid parts fail before any write, including public checks", () => {
  const s = fixture();
  s.grant(entry);
  for (const key of ["scope", "appId", "origin"]) {
    for (const value of ["", null, 3, {}, "a\0", "\n", "\u007f", "\u0085", "x".repeat(513)]) {
      const bad = { ...entry, [key]: value, isPrivate: false };
      for (const check of [s.grant, s.has, s.allowedToProbe]) {
        assert.throws(() => check(bad), TypeError);
      }
      if (key !== "origin") assert.throws(() => s.clearApp(bad), TypeError);
    }
  }
  assert.equal(s.writes(), 1);
  assert.equal(s.has(entry), true);
  s.grant({ ...entry, origin: "x".repeat(512) });
});

test("corrupt data grants nothing and is replaced on write", () => {
  for (const data of [null, 1, true, "broken", [entry]]) {
    const s = fixture(data);
    assert.equal(s.has(entry), false);
    s.grant(entry);
    assert.equal(s.open().has(entry), true);
  }
});
