"use strict";
// The one machine and the open() the fake-clock link tests share (machine-link*.test.js).
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { createFakeSpawn, serveSftp } = require("./fake-ssh-child.js");
const { createFakeClock } = require("./fake-clock.js");
const { defer } = require("./defer.js");

const KEY = "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIOwmP2ztn5D3cYz5Vt0dB2lFq1nKk8iFV7b3Qd0Q9Ytm";
const route = (id, host) => ({ id, name: `Route ${id}`, host });
const machine = (routes = [route("r1", "10.0.0.1")]) => ({ id: "m1", ssh: { user: "alice", port: 22, routes, hostKeys: [KEY] } });
const isInterrupted = (error) => error?.wireCode === "Interrupted";
const REFUSED = "ssh: connect to host 10.0.0.1 port 22: Connection refused\r\n";
const MISMATCH = "Host key verification failed.\r\n";
const DENIED = "u@h: Permission denied (publickey).\r\n";

function dataDirFor(t, name = "data") {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "asap-link-"));
  defer(t, () => fs.rmSync(base, { recursive: true, force: true }));
  return path.join(base, name);
}

async function open(t, { script, routes, env = { PATH: "/usr/bin" }, clock = createFakeClock(), ...rest } = {}) {
  const { createMachineLink } = await import("../../native/machineLink.mjs");
  const fake = createFakeSpawn(script ?? serveSftp({}));
  const dataDir = rest.dataDir ?? dataDirFor(t);
  const record = machine(routes);
  const link = createMachineLink({ machine: record, dataDir, spawn: fake.spawn, timers: clock, env, sshPath: "/usr/bin/ssh", ...rest });
  defer(t, () => link.stop());
  return { link, clock, fake, dataDir, record };
}

module.exports = { KEY, route, machine, isInterrupted, REFUSED, MISMATCH, DENIED, dataDirFor, open };
