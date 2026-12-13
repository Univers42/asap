// The argv and pin file of one machine route (DESIGN §4.3, ruling MS4–MS6). Every value is checked
// here, at the last step before ssh, so a record that slipped past the store still cannot become an
// option, a proxy or a second destination. The command-line values win over any user ssh_config
// because ssh keeps the first value it reads (proved by the ssh -G test).
import { chmodSync, mkdirSync, renameSync, writeFileSync } from "node:fs";
import { isIP } from "node:net";
import { join } from "node:path";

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

const refuse = (what) => { throw new TypeError(`machine ${what} refused`); };

const validHost = (host) => typeof host === "string"
  && (isIP(host) ? !/[%[\]]/.test(host) : HOSTNAME.test(host));

function keyType(line) {
  const match = typeof line === "string" ? KEY_LINE.exec(line) : null;
  return match && SIGNATURES.has(match[1]) ? match[1] : refuse("host key");
}

/** The HostKeyAlgorithms value: the pinned types only, each once, in pin order. */
export function hostKeyAlgorithms(hostKeys) {
  if (!Array.isArray(hostKeys) || !hostKeys.length) refuse("host key");
  return [...new Set(hostKeys.flatMap((line) => SIGNATURES.get(keyType(line))))].join(",");
}

function checkedSsh(machine, route) {
  const { user, port = 22 } = machine?.ssh ?? {};
  if (typeof machine?.id !== "string" || !ID.test(machine.id)) refuse("id");
  if (typeof user !== "string" || !USER.test(user)) refuse("user");
  if (!Number.isInteger(port) || port < 1 || port > 65535) refuse("port");
  if (!validHost(route?.host)) refuse("host");
  return { user, port, host: route.host, algorithms: hostKeyAlgorithms(machine.ssh.hostKeys) };
}

/**
 * Caveat: refuses what ssh would rewrite inside the quoted UserKnownHostsFile value: `%` and `${`
 * (expanded), `"` (ends the quote), a control character, and `\\` (argv_split folds it to one, which
 * breaks a UNC path). A data folder with only those characters in a harmless spot is refused too
 * (over-refusal: the machine reads a fixed state, the user moves the data folder).
 */
export function dataDirRefused(dataDir) {
  return typeof dataDir !== "string" || /[%"\u0000-\u001f\u007f]|\$\{|\\\\/.test(dataDir);
}

export const knownHostsPath = (dataDir, id) => join(dataDir, "machines", `${id}.known_hosts`);

/** Rewrite the machine's pin file from its record (0600 in a 0700 folder); answers its path. */
export function writeKnownHosts(dataDir, machine) {
  hostKeyAlgorithms(machine?.ssh?.hostKeys);
  if (!ID.test(machine.id)) refuse("id");
  const file = knownHostsPath(dataDir, machine.id);
  const folder = join(dataDir, "machines");
  mkdirSync(folder, { recursive: true, mode: 0o700 });
  chmodSync(folder, 0o700);
  const temp = `${file}.${process.pid}.tmp`;
  writeFileSync(temp, machine.ssh.hostKeys.map((key) => `asap-${machine.id} ${key}\n`).join(""), { mode: 0o600 });
  renameSync(temp, file);
  return file;
}

const NULL_DEVICE = process.platform === "win32" ? "NUL" : "/dev/null";

/** The exact ruled argv of one route (DESIGN §4.3). Throws TypeError on any refused value. */
export function sshArgv(machine, route, knownHostsFile) {
  const { user, port, host, algorithms } = checkedSsh(machine, route);
  if (dataDirRefused(knownHostsFile)) refuse("data folder");
  const options = [
    "BatchMode=yes", "NumberOfPasswordPrompts=0", "StrictHostKeyChecking=yes",
    `UserKnownHostsFile="${knownHostsFile}"`, `GlobalKnownHostsFile=${NULL_DEVICE}`,
    `HostKeyAlias=asap-${machine.id}`, `HostKeyAlgorithms=${algorithms}`,
    "CheckHostIP=no", "UpdateHostKeys=no", "KnownHostsCommand=none",
    "ForwardAgent=no", "ForwardX11=no", "ForwardX11Trusted=no", "ClearAllForwardings=yes", "Tunnel=no",
    "PermitLocalCommand=no", "RemoteCommand=none", "RequestTTY=no", "EscapeChar=none",
    "SessionType=subsystem", "StdinNull=no", "ForkAfterAuthentication=no",
    "ProxyCommand=none", "ProxyJump=none", "ControlMaster=no", "ControlPath=none",
    "ConnectTimeout=4", "ConnectionAttempts=1", "ServerAliveInterval=15", "ServerAliveCountMax=2",
    "LogLevel=ERROR", `HostName=${host}`,
  ];
  return ["-s", "-T", ...options.flatMap((option) => ["-o", option]), "-p", String(port), "-l", user, "--", host, "sftp"];
}
