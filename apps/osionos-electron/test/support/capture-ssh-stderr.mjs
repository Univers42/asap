// Writes test/fixtures/ssh-stderr.js: ssh's whole stderr for each way a dial ends, captured from
// the real /usr/bin/ssh with the ruled argv (native/sshArgv.mjs) against the loopback sshd fixture
// and the wire fakes, never composed by hand (machines-ssh MS53). Run it again after an OpenSSH
// upgrade and diff the fixture:
//   TMPDIR=<scratch> node test/support/capture-ssh-stderr.mjs
import { spawn, spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { sshArgv, writeKnownHosts } from "../../native/sshArgv.mjs";

const require = createRequire(import.meta.url);
const { startSshd } = require("./sshd-fixture.js");
const { disconnectServer, cuttingProxy } = require("./ssh-wire-fakes.js");

const OUT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "fixtures", "ssh-stderr.js");
const SSH = "/usr/bin/ssh";
const REAL_USER = os.userInfo().username;
const PROBE_USER = "zz-probe-user";
const CAPTURE_DIR = "/zz-capture";
const DENIAL = `${PROBE_USER}@127.0.0.1: Permission denied (publickey).`;
const base = fs.mkdtempSync(path.join(os.tmpdir(), "asap-capture-"));

let dials = 0;
function dial({ sshd, port, hostKey, user = PROBE_USER, pins = null }) {
  // A numbered folder, so a second capture differs from the first only where ssh's text does.
  const dataDir = path.join(base, `data-${++dials}`);
  const machine = { id: "m1", ssh: { user, port, routes: [{ id: "r1", name: "r1", host: "127.0.0.1" }], hostKeys: [hostKey] } };
  const file = writeKnownHosts(dataDir, machine);
  if (pins !== null) fs.writeFileSync(file, pins);
  const args = [...sshd.identityArgs, ...sshArgv(machine, machine.ssh.routes[0], file)];
  return new Promise((resolve) => {
    const child = spawn(SSH, args, { env: { PATH: process.env.PATH, HOME: process.env.HOME }, stdio: "pipe" });
    let stderr = "";
    child.stderr.on("data", (data) => { stderr += data; });
    child.stdout.resume();
    const timer = setTimeout(() => child.kill("SIGKILL"), 15_000);
    child.once("close", () => { clearTimeout(timer); resolve(stderr); });
  });
}

async function withSshd(options, run) {
  const sshd = await startSshd(options);
  try { return await run(sshd); } finally { await sshd.stop(); }
}

async function withFake(fake, run) {
  try { return await run(fake); } finally { await fake.close(); }
}

const closedPort = () => new Promise((resolve) => {
  const server = net.createServer();
  server.listen(0, "127.0.0.1", () => { const { port } = server.address(); server.close(() => resolve(port)); });
});

// name → [how it was produced, the dial]
const CASES = {
  "key-changed": ["sshd serves an ed25519 key, the pin is another ed25519 key",
    () => withSshd({}, (s) => dial({ sshd: s, port: s.port, hostKey: s.wrongHostKeyLine }))],
  "unknown-type": ["the pin file is empty",
    () => withSshd({}, (s) => dial({ sshd: s, port: s.port, hostKey: s.hostKeyLine, pins: "" }))],
  "no-type": ["sshd serves only an RSA key, the pin is ed25519",
    () => withSshd({ hostKeyType: "rsa" }, (s) => dial({ sshd: s, port: s.port, hostKey: s.wrongHostKeyLine }))],
  "needs-key": ["the client key is not in authorized_keys",
    () => withSshd({ authorize: false }, (s) => dial({ sshd: s, port: s.port, hostKey: s.hostKeyLine }))],
  "no-sftp": ["sshd serves no sftp subsystem; the local user signs in",
    () => withSshd({ sftp: false }, (s) => dial({ sshd: s, port: s.port, hostKey: s.hostKeyLine, user: REAL_USER }))],
  refused: ["nothing listens on the port",
    () => withSshd({}, async (s) => dial({ sshd: s, port: await closedPort(), hostKey: s.hostKeyLine }))],
  closed: ["a proxy passes the server's version line and ends the connection",
    () => withSshd({}, async (s) => withFake(await cuttingProxy(s.port, { serverBytes: 40 }), (p) => dial({ sshd: s, port: p.port, hostKey: s.hostKeyLine })))],
  reset: ["a proxy passes 600 bytes of the client and resets the connection mid key exchange",
    () => withSshd({}, async (s) => withFake(await cuttingProxy(s.port, { clientBytes: 600, mode: "reset" }), (p) => dial({ sshd: s, port: p.port, hostKey: s.hostKeyLine })))],
  "disconnect-forged-key-changed": ["an unpinned server disconnects before kex with the reason 'Host key verification failed.'",
    () => withSshd({}, async (s) => withFake(await disconnectServer("Host key verification failed."), (f) => dial({ sshd: s, port: f.port, hostKey: s.hostKeyLine })))],
  "disconnect-forged-denial": ["an unpinned server disconnects before kex with a two-line CRLF reason ending in a denial",
    () => withSshd({}, async (s) => withFake(await disconnectServer(`x\r\n${DENIAL}`), (f) => dial({ sshd: s, port: f.port, hostKey: s.hostKeyLine })))],
  "banner-key-changed-then-denial": ["the pinned server's banner is 'Host key verification failed.'; the client key is not authorized",
    () => withSshd({ authorize: false, banner: "Host key verification failed.\n" }, (s) => dial({ sshd: s, port: s.port, hostKey: s.hostKeyLine }))],
  "banner-no-type-then-denial": ["the pinned server's banner forges a no-matching-type line; the client key is not authorized",
    () => withSshd({ authorize: false, banner: "Unable to negotiate with 1.2.3.4 port 22: no matching host key type found. Their offer: x\r\n" }, (s) => dial({ sshd: s, port: s.port, hostKey: s.hostKeyLine }))],
  "banner-denial-then-no-sftp": ["the pinned server's banner forges a denial; the user signs in and the server has no sftp",
    () => withSshd({ sftp: false, banner: `${DENIAL}\n` }, (s) => dial({ sshd: s, port: s.port, hostKey: s.hostKeyLine, user: REAL_USER }))],
  "banner-disconnect-then-denial": ["the pinned server's banner forges a disconnect line; the client key is not authorized",
    () => withSshd({ authorize: false, banner: "Received disconnect from 1.2.3.4 port 22:2: x\n" }, (s) => dial({ sshd: s, port: s.port, hostKey: s.hostKeyLine }))],
};

// The only edits: the temp folder and the local user name, so the fixture names no real path or
// account. Both are plain string replacements of values this script chose or read.
const scrub = (text) => text.split(base).join(CAPTURE_DIR).split(os.tmpdir()).join(CAPTURE_DIR).split(REAL_USER).join(PROBE_USER);

const captured = {};
try {
  for (const [name, [how, run]] of Object.entries(CASES)) captured[name] = { how, stderr: scrub(await run()) };
} finally {
  fs.rmSync(base, { recursive: true, force: true });
}
// ssh -V prints to stderr.
const version = spawnSync(SSH, ["-V"], { encoding: "utf8" }).stderr.trim();
const body = Object.entries(captured).map(([name, entry]) => `  ${JSON.stringify(name)}: ${JSON.stringify(entry)},`).join("\n");
fs.writeFileSync(OUT, `"use strict";
// GENERATED by test/support/capture-ssh-stderr.mjs; never edit by hand, run it again.
// Command (from apps/osionos-electron): TMPDIR=${process.env.TMPDIR} node test/support/capture-ssh-stderr.mjs
// ssh: ${version}
// Captured: ${new Date().toISOString().slice(0, 10)}
// Each stderr is the whole of what /usr/bin/ssh printed for one dial with the ruled argv against
// the loopback sshd fixture or a wire fake (test/support/ssh-wire-fakes.js). Only the temp
// folder (now ${CAPTURE_DIR}) and the local user name (now ${PROBE_USER}) were replaced.
module.exports = {
${body}
};
`);
console.log(`wrote ${OUT}: ${Object.keys(captured).length} cases`);
