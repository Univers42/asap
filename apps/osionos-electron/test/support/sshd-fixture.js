"use strict";
// A private sshd of the current user on a loopback address for the machine tests: its own host
// keys, client key and authorized_keys in a temp tree, never the real ~/.ssh nor the system sshd. The
// client side is pointed at the temp tree through an `ssh -F` config the test passes as extra args,
// because ssh reads ~/.ssh/config from the passwd entry, not from $HOME (probed: HOME=<tmp> ssh -G
// still printed the real config's port).
const { spawn, execFileSync } = require("node:child_process");
const fs = require("node:fs");
const net = require("node:net");
const os = require("node:os");
const path = require("node:path");

const SSHD = "/usr/sbin/sshd";
const KEYGEN = "/usr/bin/ssh-keygen";

/** Why the sshd tests cannot run here, or null when they can. */
function sshdSkipReason() {
  if (process.platform === "win32") return "no OpenSSH server fixture on win32";
  for (const bin of [SSHD, KEYGEN, "/usr/bin/ssh"]) if (!fs.existsSync(bin)) return `${bin} missing`;
  return null;
}

function freePort(address) {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once("error", reject);
    server.listen(0, address, () => { const { port } = server.address(); server.close(() => resolve(port)); });
  });
}

const KEY_TYPES = { ed25519: ["-t", "ed25519"], rsa: ["-t", "rsa", "-b", "2048"] };
const keygen = (file, type = "ed25519") => execFileSync(KEYGEN, ["-q", ...KEY_TYPES[type], "-N", "", "-f", file], { stdio: "ignore", timeout: 10_000 });
const pubLine = (file) => fs.readFileSync(`${file}.pub`, "utf8").trim().split(/\s+/).slice(0, 2).join(" ");

// Caveat: readiness is "the banner arrived", polled every 50 ms for 5 s; a host so loaded that
// sshd needs longer fails the fixture (a false failure, never a false pass).
function waitForBanner(port, address, deadline = Date.now() + 5000) {
  return new Promise((resolve, reject) => {
    const attempt = () => {
      const socket = net.connect(port, address);
      socket.once("data", (d) => { socket.destroy(); if (String(d).startsWith("SSH-2.0")) resolve(); else retry(); });
      socket.once("error", () => { socket.destroy(); retry(); });
    };
    const retry = () => (Date.now() > deadline ? reject(new Error("sshd fixture never answered")) : setTimeout(attempt, 50));
    attempt();
  });
}

function writeConfig(dir, { port, address, authorize, sftp, logFile, banner, keyOptions }) {
  if (banner !== null) fs.writeFileSync(path.join(dir, "banner"), banner);
  const keyLine = `${keyOptions ? `${keyOptions} ` : ""}${fs.readFileSync(path.join(dir, "client_key.pub"), "utf8")}`;
  fs.writeFileSync(path.join(dir, "authorized_keys"), authorize ? keyLine : "", { mode: 0o600 });
  fs.writeFileSync(path.join(dir, "sshd_config"), [
    `Port ${port}`, `ListenAddress ${address}`, `HostKey ${path.join(dir, "host_key")}`,
    `AuthorizedKeysFile ${path.join(dir, "authorized_keys")}`, "PasswordAuthentication no",
    "KbdInteractiveAuthentication no", "UsePAM no", "StrictModes no", `PidFile ${path.join(dir, "sshd.pid")}`,
    sftp ? "Subsystem sftp internal-sftp" : "", logFile ? "LogLevel DEBUG1" : "",
    banner !== null ? `Banner ${path.join(dir, "banner")}` : "", "",
  ].join("\n"));
  // The client config the tests hand to ssh with -F: only this key, never the agent.
  fs.writeFileSync(path.join(dir, "client_config"), [
    "Host *", `  IdentityFile ${path.join(dir, "client_key")}`, "  IdentitiesOnly yes", "  IdentityAgent none", "",
  ].join("\n"));
}

/**
 * Start sshd. `authorize: false` leaves the client key out (needs-key); `sftp: false` serves no
 * sftp subsystem (no-sftp); `wrongHostKeyLine` is a second host key sshd does not serve (key-changed).
 * `address` and `port` put a second sshd on another loopback address at the first one's port, so
 * one machine's two routes reach two different host keys. `logFile` writes sshd's DEBUG1 log
 * there instead of stderr, whole, for a caller that must read every line (`log()` keeps 8 KiB).
 * `hostKeyType: "rsa"` serves a 2048-bit RSA host key instead of ed25519 (MS43: a key of a type
 * the record does not pin); the other host key and the client key stay ed25519. `banner` is text
 * sshd sends before authentication, after key exchange (MS50/MS53: only the pinned key's holder
 * can put lines into ssh's stderr this way). `keyOptions` goes in front of the client key in
 * authorized_keys, as an owner pastes the write key line (MW16).
 */
async function startSshd({ authorize = true, sftp = true, address = "127.0.0.1", port = null, logFile = null, hostKeyType = "ed25519", banner = null, keyOptions = null } = {}) {
  // sftp realpath answers with symlinks resolved; macOS tmpdir is a /var link to /private/var.
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), "asap-sshd-")));
  fs.chmodSync(dir, 0o700);
  keygen(path.join(dir, "host_key"), hostKeyType);
  for (const name of ["other_host_key", "client_key"]) keygen(path.join(dir, name));
  const listen = port ?? await freePort(address);
  writeConfig(dir, { port: listen, address, authorize, sftp, logFile, banner, keyOptions });
  const child = spawn(SSHD, ["-D", ...(logFile ? ["-E", logFile] : ["-e"]), "-f", path.join(dir, "sshd_config")], { stdio: ["ignore", "ignore", "pipe"] });
  let log = "";
  child.stderr.on("data", (d) => { log = (log + d).slice(-8192); });
  const exited = new Promise((resolve) => child.once("exit", resolve));
  const stop = async () => {
    if (child.exitCode === null && child.signalCode === null) { child.kill("SIGKILL"); await exited; }
    fs.rmSync(dir, { recursive: true, force: true });
  };
  try {
    await waitForBanner(listen, address);
  } catch (error) {
    await stop();
    throw new Error(`${error.message}: ${log}`);
  }
  return {
    port: listen, address, dir, stop,
    hostKeyLine: pubLine(path.join(dir, "host_key")),
    wrongHostKeyLine: pubLine(path.join(dir, "other_host_key")),
    clientKey: path.join(dir, "client_key"),
    identityArgs: ["-F", path.join(dir, "client_config")],
    log: () => log,
  };
}

module.exports = { startSshd, sshdSkipReason };
