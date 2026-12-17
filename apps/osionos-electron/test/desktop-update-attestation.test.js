"use strict";
// The real 0.6.105 attestation (GitHub attestations API, 2026-12-17), and lookalikes made with
// openssl: the same statement and SAN, signed under a self-made "sigstore-intermediate" (ca).
// With that CA passed as the pin, the checks after the chain are reached one by one.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { signedDigests, RELEASE_SIGNERS } = require("../desktop-update-attestation");
const { listedSha256 } = require("../desktop-update");

const fixture = (name) => fs.readFileSync(path.join(__dirname, "fixtures", "update", name), "utf8");
const real = () => JSON.parse(fixture("attestation-0.6.105.json"));

test("the release workflow's attestation vouches for every file of its release", () => {
  const digests = signedDigests(real());
  const sums = fixture("SHA256SUMS-0.6.105.txt");
  for (const name of ["osionos-0.6.105-arm64-mac.zip", "osionos-0.6.105.AppImage", "osionos-desktop_0.6.105_amd64.deb", "osionos-Setup-0.6.105.exe"]) {
    assert.equal(digests.get(name), listedSha256(sums, name), name);
  }
  assert.equal(digests.get("osionos-desktop_0.6.106_amd64.deb"), undefined, "an old attestation names only its own version's files");
});

test("one flipped byte in the signed statement is refused", () => {
  const bundle = real();
  const body = Buffer.from(bundle.dsseEnvelope.payload, "base64");
  body[body.indexOf("ce1dbb21")] ^= 1;
  bundle.dsseEnvelope.payload = body.toString("base64");
  assert.throws(() => signedDigests(bundle), /signature does not match/);
});

test("another workflow of the repository is not the release workflow", () => {
  const baasOnly = ["URI:https://github.com/Univers42/asap/.github/workflows/baas-release.yml@refs/heads/develop"];
  assert.throws(() => signedDigests(real(), { signers: baasOnly }), /signed by URI:https:\/\/github.com\/Univers42\/asap\/.github\/workflows\/osionos-desktop-release.yml@refs\/heads\/develop, not by/);
  assert.ok(RELEASE_SIGNERS.every((s) => s.includes("/osionos-desktop-release.yml@refs/heads/")));
});

const made = () => JSON.parse(fixture("attestation-self-made.json"));

test("a certificate from a self-made CA with the right name is refused", () => {
  assert.throws(() => signedDigests(made().inTime), /not issued by Sigstore's Fulcio/);
});

test("past the chain, the issuer must be GitHub Actions and the signing time inside the certificate's validity", () => {
  const { ca, noIssuer, inTime, late } = made();
  assert.equal(signedDigests(inTime, { intermediate: ca }).get("SHA256SUMS.txt").length, 64, "the lookalike passes once its CA is the pin");
  assert.throws(() => signedDigests(noIssuer, { intermediate: ca }), /not issued for a GitHub Actions run/);
  assert.throws(() => signedDigests(late, { intermediate: ca }), /not signed while its certificate was valid/);
  assert.throws(() => signedDigests({ ...inTime, verificationMaterial: { certificate: inTime.verificationMaterial.certificate } }, { intermediate: ca }), /not signed while/);
});

test("anything that is not one certificate and one signature is refused", () => {
  for (const broken of [null, {}, { verificationMaterial: {} }, { ...real(), dsseEnvelope: { ...real().dsseEnvelope, signatures: [] } }]) {
    assert.throws(() => signedDigests(broken), /not a Sigstore bundle/);
  }
});
