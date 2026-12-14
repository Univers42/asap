// The argv and pin file of one machine route (DESIGN §4.3, ruling MS4–MS6). Every value is checked
// here, at the last step before ssh, so a record that slipped past the store still cannot become an
// option, a proxy or a second destination. The command-line values win over any user ssh_config
// because ssh keeps the first value it reads (proved by the ssh -G test).
import { chmodSync, mkdirSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import grammar from "../desktop-ssh-grammar.js";

const { SIGNATURES, validId, validUser, validPort, validHost, keyLineType } = grammar;

const refuse = (what) => { throw new TypeError(`machine ${what} refused`); };
const keyType = (line) => keyLineType(line) ?? refuse("host key");

/**
 * The HostKeyAlgorithms value: the signatures of the one pinned key (MS43). A record pinning more
 * than one line is invalid (MS44), never trimmed: picking one here would be a silent re-pin.
 */
export function hostKeyAlgorithms(hostKeys) {
  if (!Array.isArray(hostKeys) || hostKeys.length !== 1) refuse("host key");
  return SIGNATURES.get(keyType(hostKeys[0])).join(",");
}

function checkedSsh(machine, route) {
  const { user, port = 22 } = machine?.ssh ?? {};
  if (!validId(machine?.id)) refuse("id");
  if (!validUser(user)) refuse("user");
  if (!validPort(port)) refuse("port");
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
  if (!validId(machine.id)) refuse("id");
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
    // MS46: an SSHFP answer is not the pinned key, and a canonicalised name re-matches the owner's Host blocks.
    "VerifyHostKeyDNS=no", "CanonicalizeHostname=no",
    "ForwardAgent=no", "ForwardX11=no", "ForwardX11Trusted=no", "ClearAllForwardings=yes", "Tunnel=no",
    "PermitLocalCommand=no", "RemoteCommand=none", "RequestTTY=no", "EscapeChar=none",
    "SessionType=subsystem", "StdinNull=no", "ForkAfterAuthentication=no",
    "ProxyCommand=none", "ProxyJump=none", "ControlMaster=no", "ControlPath=none",
    "ConnectTimeout=4", "ConnectionAttempts=1", "ServerAliveInterval=15", "ServerAliveCountMax=2",
    "LogLevel=ERROR", `HostName=${host}`,
  ];
  return ["-s", "-T", ...options.flatMap((option) => ["-o", option]), "-p", String(port), "-l", user, "--", host, "sftp"];
}
