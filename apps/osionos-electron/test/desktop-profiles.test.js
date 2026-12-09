"use strict";
// Server profiles (groot ADR 0091 L14/L15): a broken or hostile choice never points the app at a
// stranger, a remote server is https (http only on this computer), and every remote origin has
// its own storage partition.
const { describe, it, beforeEach, after } = require("node:test");
const assert = require("node:assert/strict");
const { assertOwnerOnly } = require("./owner-only");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { PRESETS, serverOrigin, activeProfile, chooseProfile, partitionFor, isSameOrigin } = require("../desktop-profiles");

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "profiles-"));
const file = path.join(dir, "profiles.json");
after(() => fs.rmSync(dir, { recursive: true, force: true }));

describe("serverOrigin", () => {
  it("accepts https anywhere and http on loopback only", () => {
    assert.equal(serverOrigin("https://example.org/app?x=1"), "https://example.org");
    assert.equal(serverOrigin(" http://127.0.0.1:4000/ "), "http://127.0.0.1:4000");
    assert.equal(serverOrigin("http://localhost:8080"), "http://localhost:8080");
  });

  it("refuses http off this computer, credentials, other schemes and garbage", () => {
    for (const bad of ["http://192.168.1.5:4000", "http://example.org", "https://u:p@example.org", "file:///etc/passwd", "javascript:alert(1)", "app://osionos", "", null, "not a url"]) {
      assert.equal(serverOrigin(bad), null, String(bad));
    }
  });
});

describe("activeProfile / chooseProfile", () => {
  beforeEach(() => fs.rmSync(file, { force: true }));

  it("defaults to local without a store, and for a corrupt or unknown one", () => {
    assert.deepEqual(activeProfile(file), { name: "local", origin: null });
    fs.writeFileSync(file, "{not json");
    assert.deepEqual(activeProfile(file), { name: "local", origin: null });
    fs.writeFileSync(file, JSON.stringify({ active: "__proto__" }));
    assert.deepEqual(activeProfile(file), { name: "local", origin: null });
    fs.writeFileSync(file, JSON.stringify({ active: "custom", custom: "http://evil.example" }));
    assert.deepEqual(activeProfile(file), { name: "local", origin: null });
  });

  it("activates the presets with their origins", () => {
    assert.deepEqual(chooseProfile(file, "beta"), { name: "beta", origin: new URL(PRESETS.beta.url).origin });
    assert.deepEqual(chooseProfile(file, "production"), { name: "production", origin: new URL(PRESETS.production.url).origin });
    assert.deepEqual(chooseProfile(file, "local"), { name: "local", origin: null });
  });

  it("stores a custom server as its origin, 0600, and refuses an invalid one without saving", () => {
    assert.deepEqual(chooseProfile(file, "custom", "https://asap.example.org/x"), { name: "custom", origin: "https://asap.example.org" });
    assertOwnerOnly(file);
    assert.throws(() => chooseProfile(file, "custom", "http://10.0.0.2"), /https, or http on this computer/);
    assert.throws(() => chooseProfile(file, "nope"), /Unknown profile/);
    assert.deepEqual(activeProfile(file), { name: "custom", origin: "https://asap.example.org" });
  });
});

describe("partitionFor / isSameOrigin", () => {
  it("gives each remote origin its own persistent partition", () => {
    const a = partitionFor("https://a.example");
    assert.match(a, /^persist:server-[0-9a-f]{16}$/);
    assert.equal(partitionFor("https://a.example"), a);
    assert.notEqual(partitionFor("https://b.example"), a);
  });

  it("matches the origin exactly: scheme, host and port", () => {
    assert.equal(isSameOrigin("https://a.example/x/y?z", "https://a.example"), true);
    for (const other of ["http://a.example/", "https://a.example:444/", "https://b.a.example/", "app://osionos/index.html", "garbage"]) {
      assert.equal(isSameOrigin(other, "https://a.example"), false, other);
    }
  });
});
