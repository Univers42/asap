"use strict";
// Who built an ASAP Local release, checked before the updater trusts any of its files (devil ruling
// UP1, 2026-12-17). The release workflow's build-provenance attestation is a Sigstore bundle: a
// certificate Fulcio issued to one workflow run, and a DSSE-signed in-toto statement listing the
// SHA-256 of every file the run released. node:crypto only, no sigstore dependency.
// Caveat: the Rekor transparency-log entry is not checked, and the certificate's 10-minute validity
// is compared with the bundle's own integratedTime, which nothing here verifies: an attestation
// missing from the public log, or carrying a made-up time, passes.
// Caveat: the Fulcio intermediate is pinned (valid to 2031-10-05). If Sigstore rotates it, every
// update fails closed ("does not chain") until a build with the new one is installed by hand.

const crypto = require("node:crypto");

// sigstore-intermediate, sha256 15d795348226b464…; the same bytes in sigstore/root-signing
// targets/trusted_root.json and in npm's bundled @sigstore/tuf seeds.json (read 2026-12-17).
const FULCIO_INTERMEDIATE = `-----BEGIN CERTIFICATE-----
MIICGjCCAaGgAwIBAgIUALnViVfnU0brJasmRkHrn/UnfaQwCgYIKoZIzj0EAwMw
KjEVMBMGA1UEChMMc2lnc3RvcmUuZGV2MREwDwYDVQQDEwhzaWdzdG9yZTAeFw0y
MjA0MTMyMDA2MTVaFw0zMTEwMDUxMzU2NThaMDcxFTATBgNVBAoTDHNpZ3N0b3Jl
LmRldjEeMBwGA1UEAxMVc2lnc3RvcmUtaW50ZXJtZWRpYXRlMHYwEAYHKoZIzj0C
AQYFK4EEACIDYgAE8RVS/ysH+NOvuDZyPIZtilgUF9NlarYpAd9HP1vBBH1U5CV7
7LSS7s0ZiH4nE7Hv7ptS6LvvR/STk798LVgMzLlJ4HeIfF3tHSaexLcYpSASr1kS
0N/RgBJz/9jWCiXno3sweTAOBgNVHQ8BAf8EBAMCAQYwEwYDVR0lBAwwCgYIKwYB
BQUHAwMwEgYDVR0TAQH/BAgwBgEB/wIBADAdBgNVHQ4EFgQU39Ppz1YkEZb5qNjp
KFWixi4YZD8wHwYDVR0jBBgwFoAUWMAeX5FFpWapesyQoZMi0CrFxfowCgYIKoZI
zj0EAwMDZwAwZAIwPCsQK4DYiZYDPIaDi5HFKnfxXx6ASSVmERfsynYBiX2X6SJR
nZU84/9DZdnFvvxmAjBOt6QpBlc4J/0DxvkTCqpclvziL6BCCPnjdlIB3Pu3BxsP
mygUY7Ii2zbdCdliiow=
-----END CERTIFICATE-----`;

const RELEASE_SIGNERS = ["main", "develop"].map(
  (branch) => `URI:https://github.com/Univers42/asap/.github/workflows/osionos-desktop-release.yml@refs/heads/${branch}`);
const CODE_SIGNING = "1.3.6.1.5.5.7.3.3";
const GITHUB_ACTIONS = "https://token.actions.githubusercontent.com";
// Fulcio's OIDC-issuer extensions: 1.3.6.1.4.1.57264.1.1 holds the raw string, .1.8 a DER UTF8String.
const ISSUER_V1 = Buffer.from("060a2b0601040183bf300101", "hex");
const ISSUER_V2 = Buffer.from("060a2b0601040183bf300108", "hex");

// The value of a short (< 128 byte) extension found by its encoded OID, or null.
// Caveat: a byte search, exact for Fulcio's certificates, which carry each OID once and no longer values.
function extensionValue(der, oid) {
  let at = der.indexOf(oid);
  if (at < 0) return null;
  at += oid.length;
  if (der[at] === 0x01) at += 3;
  if (der[at] !== 0x04 || der[at + 1] >= 0x80) return null;
  return der.subarray(at + 2, at + 2 + der[at + 1]);
}

function oidcIssuer(leaf) {
  const v2 = extensionValue(leaf.raw, ISSUER_V2);
  if (v2 && v2[0] === 0x0c && v2[1] === v2.length - 2) return v2.subarray(2).toString("utf8");
  const v1 = extensionValue(leaf.raw, ISSUER_V1);
  return v1 ? v1.toString("utf8") : null;
}

// Fulcio's certificates last 10 minutes, so the signing time is the log's, never now.
function signedInValidity(leaf, bundle) {
  const at = Number(bundle?.verificationMaterial?.tlogEntries?.[0]?.integratedTime) * 1000;
  return Number.isFinite(at) && at >= Date.parse(leaf.validFrom) && at <= Date.parse(leaf.validTo);
}
const IN_TOTO = "application/vnd.in-toto+json";

// DSSE signs this pre-authentication encoding, never the bare payload.
const pae = (type, body) => Buffer.concat([Buffer.from(`DSSEv1 ${Buffer.byteLength(type)} ${type} ${body.length} `), body]);

// file name → sha256 that the release workflow signed; throws naming the first check that failed.
function signedDigests(bundle, { intermediate = FULCIO_INTERMEDIATE, signers = RELEASE_SIGNERS } = {}) {
  const raw = bundle?.verificationMaterial?.certificate?.rawBytes;
  const envelope = bundle?.dsseEnvelope;
  if (typeof raw !== "string" || !envelope || !Array.isArray(envelope.signatures) || envelope.signatures.length !== 1) {
    throw new Error("the attestation is not a Sigstore bundle with one certificate and one signature");
  }
  const leaf = new crypto.X509Certificate(Buffer.from(raw, "base64"));
  const issuer = new crypto.X509Certificate(intermediate);
  if (!leaf.checkIssued(issuer) || !leaf.verify(issuer.publicKey)) throw new Error("the attestation's certificate was not issued by Sigstore's Fulcio");
  if (!(leaf.keyUsage || []).includes(CODE_SIGNING)) throw new Error("the attestation's certificate is not for code signing");
  if (oidcIssuer(leaf) !== GITHUB_ACTIONS) throw new Error("the attestation's certificate was not issued for a GitHub Actions run");
  if (!signedInValidity(leaf, bundle)) throw new Error("the attestation was not signed while its certificate was valid");
  if (!signers.includes(leaf.subjectAltName)) throw new Error(`the release was signed by ${leaf.subjectAltName}, not by the ASAP Local release workflow`);
  if (envelope.payloadType !== IN_TOTO || typeof envelope.payload !== "string") throw new Error("the attestation does not carry an in-toto statement");
  const body = Buffer.from(envelope.payload, "base64");
  const signature = Buffer.from(String(envelope.signatures[0].sig), "base64");
  if (!crypto.verify("sha256", pae(envelope.payloadType, body), leaf.publicKey, signature)) throw new Error("the attestation's signature does not match its statement");
  const digests = new Map();
  for (const subject of JSON.parse(body.toString("utf8")).subject || []) {
    const sha = subject?.digest?.sha256;
    if (typeof subject?.name === "string" && /^[0-9a-f]{64}$/.test(sha)) digests.set(subject.name, sha);
  }
  return digests;
}

module.exports = { signedDigests, RELEASE_SIGNERS };
