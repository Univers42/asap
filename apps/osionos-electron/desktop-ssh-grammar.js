"use strict";
// The one grammar of a machine record's ssh values (DESIGN §4.3, ruling MS4). The store checks a
// request with it and native/sshArgv.mjs checks the record again right before ssh, so a value
// refused here can never become an ssh option, a proxy or a second destination. CommonJS because
// the store (desktop-systems.js) is CommonJS; the ESM side imports it by default import.
const { createHash } = require("node:crypto");
const { isIP } = require("node:net");

const ID = /^(?!-)[A-Za-z0-9_-]{1,64}$/;
const USER = /^(?!-)[A-Za-z0-9._-]{1,32}$/;
const HOSTNAME = /^(?!-)[A-Za-z0-9._-]{1,253}$/;
const KEY_LINE = /^([a-z0-9@.-]+) ([A-Za-z0-9+/]+={0,2})$/;
// The sha1 "ssh-rsa" signature is never offered: an rsa pin accepts only the sha2 signatures.
const SIGNATURES = new Map([
  ["ssh-ed25519", ["ssh-ed25519"]],
  ["ecdsa-sha2-nistp256", ["ecdsa-sha2-nistp256"]],
  ["ecdsa-sha2-nistp384", ["ecdsa-sha2-nistp384"]],
  ["ecdsa-sha2-nistp521", ["ecdsa-sha2-nistp521"]],
  ["sk-ssh-ed25519@openssh.com", ["sk-ssh-ed25519@openssh.com"]],
  ["sk-ecdsa-sha2-nistp256@openssh.com", ["sk-ecdsa-sha2-nistp256@openssh.com"]],
  ["ssh-rsa", ["rsa-sha2-512", "rsa-sha2-256"]],
]);

const validId = (id) => typeof id === "string" && ID.test(id);
const validUser = (user) => typeof user === "string" && USER.test(user);
const validPort = (port) => Number.isInteger(port) && port >= 1 && port <= 65535;
const validHost = (host) => typeof host === "string"
  && (isIP(host) ? !/[%[\]]/.test(host) : HOSTNAME.test(host));

/** The key type of a `<type> <base64>` pin line, or null when the line or its type is not one. */
function keyLineType(line) {
  const match = typeof line === "string" ? KEY_LINE.exec(line) : null;
  return match && SIGNATURES.has(match[1]) ? match[1] : null;
}

/** ssh-keygen -lf's form: "SHA256:" and the unpadded base64 of the blob's digest; null for no key line. */
function keyFingerprint(line) {
  if (!keyLineType(line)) return null;
  const blob = Buffer.from(line.split(" ")[1], "base64");
  return `SHA256:${createHash("sha256").update(blob).digest("base64").replace(/=+$/, "")}`;
}

// The size of an ssh-rsa line's modulus in bits; 0 for any other line or a blob that does not
// decode, so a caller comparing against a floor refuses both. Blob: string "ssh-rsa", mpint e, mpint n.
function rsaBits(line) {
  if (keyLineType(line) !== "ssh-rsa") return 0;
  const blob = Buffer.from(line.split(" ")[1], "base64");
  const fields = [];
  for (let at = 0; fields.length < 3;) {
    const end = at + 4 <= blob.length ? at + 4 + blob.readUInt32BE(at) : Infinity;
    if (end > blob.length) return 0;
    fields.push(blob.subarray(at + 4, end));
    at = end;
  }
  const [name, , modulus] = fields;
  const first = modulus.findIndex((byte) => byte !== 0);
  if (name.toString() !== "ssh-rsa" || first === -1) return 0;
  return (modulus.length - first - 1) * 8 + modulus[first].toString(2).length;
}

// The key pinned (MS42) and shown in box 2. ecdsa ranks by curve size and rsa last because its
// strength depends on a modulus length the line does not state without decoding it.
// Caveat: a type outside this table (an sk key) sorts after rsa, so a pin set of only such keys
// shows its first line as given.
const STRENGTH = ["ssh-ed25519", "ecdsa-sha2-nistp521", "ecdsa-sha2-nistp384", "ecdsa-sha2-nistp256", "ssh-rsa"];
const rank = (line) => { const at = STRENGTH.indexOf(keyLineType(line)); return at === -1 ? STRENGTH.length : at; };
const byStrength = (lines) => [...lines].sort((a, b) => rank(a) - rank(b));

module.exports = { SIGNATURES, validId, validUser, validPort, validHost, keyLineType, keyFingerprint, rsaBits, byStrength };
