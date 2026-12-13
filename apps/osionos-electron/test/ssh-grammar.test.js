"use strict";
// The host key helpers box 2 and the pin order rest on (ruling MS15): the fingerprint the owner
// compares with `ssh-keygen -lf` on the machine, and which key is the strongest.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { execFileSync } = require("node:child_process");
const { defer } = require("./support/defer.js");
const { keyFingerprint, byStrength } = require("../desktop-ssh-grammar.js");

// Vectors printed by OpenSSH 9.6 `ssh-keygen -lf` for keys generated once for this test.
const ED = "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIDZUu+S7r1cAf+020w26EUpKY+8txxQ/Kz35q5zdtX56";
const EC = "ecdsa-sha2-nistp256 AAAAE2VjZHNhLXNoYTItbmlzdHAyNTYAAAAIbmlzdHAyNTYAAABBBA92nLGtTzTh7J41lGyGVXQstAoRIt1Js1Z1awxq5Fizukm84nLoG55palOemzHSXjuuuKyehLTEzxTbeziVjNY=";
const RSA = "ssh-rsa AAAAB3NzaC1yc2EAAAADAQABAAABAQC7";
const KEYGEN = "/usr/bin/ssh-keygen";

test("MS15: a key's fingerprint is ssh-keygen's SHA256 form of its blob", () => {
  assert.equal(keyFingerprint(ED), "SHA256:p2oBR8TPwy74jF66cKIrzSpCBsh7aphbkNZvjdUM6tg");
  assert.equal(keyFingerprint(EC), "SHA256:Kdr5ZbJ/zyw/FfsZ2j1rP6xDwNoIVlOhYgFSDKXuR98");
  assert.equal(keyFingerprint("ssh-dss AAAA"), null);
});

test("MS15: a freshly generated key prints the same fingerprint as ssh-keygen -lf", { skip: !fs.existsSync(KEYGEN) && `${KEYGEN} missing` }, (t) => {
  const dir = fs.mkdtempSync(path.join(process.env.TMPDIR || require("node:os").tmpdir(), "asap-fp-"));
  defer(t, () => fs.rmSync(dir, { recursive: true, force: true }));
  for (const type of ["ed25519", "ecdsa", "rsa"]) {
    const file = path.join(dir, type);
    execFileSync(KEYGEN, ["-q", "-t", type, "-N", "", "-f", file], { stdio: "ignore", timeout: 20_000 });
    const line = fs.readFileSync(`${file}.pub`, "utf8").trim().split(" ").slice(0, 2).join(" ");
    const printed = execFileSync(KEYGEN, ["-lf", `${file}.pub`], { encoding: "utf8", timeout: 10_000 }).split(" ")[1];
    assert.equal(keyFingerprint(line), printed, type);
  }
});

test("MS15: keys order strongest first: ed25519, then ecdsa by curve size, then rsa", () => {
  const p384 = "ecdsa-sha2-nistp384 AAAA";
  const p521 = "ecdsa-sha2-nistp521 AAAA";
  assert.deepEqual(byStrength([RSA, EC, p384, ED, p521]), [ED, p521, p384, EC, RSA]);
});
