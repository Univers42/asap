"use strict";
// The one grammar of a machine record's ssh values (DESIGN §4.3, ruling MS4). The store checks a
// request with it and native/sshArgv.mjs checks the record again right before ssh, so a value
// refused here can never become an ssh option, a proxy or a second destination. CommonJS because
// the store (desktop-systems.js) is CommonJS; the ESM side imports it by default import.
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

module.exports = { SIGNATURES, validId, validUser, validPort, validHost, keyLineType };
