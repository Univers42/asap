"use strict";
// The machines page against real OpenSSH and private loopback sshds, through the route handlers of
// a started files edition: add, ready by route name, connect, delete, and what stays on disk (MS18).
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { startSshd, sshdSkipReason } = require("./support/sshd-fixture.js");
const { bootMachines } = require("./support/machines-edition.js");
const { defer } = require("./support/defer.js");

const SKIP = { skip: sshdSkipReason() ?? false, timeout: 30_000 };
// Two routes share one port, so the second sshd needs a second loopback address; macOS lo0 carries
// only 127.0.0.1 (binding 127.0.0.2 fails "Can't assign requested address" without `ifconfig lo0 alias`).
const SECOND_LOOPBACK = { ...SKIP, skip: SKIP.skip || (process.platform === "darwin" ? "macOS lo0 has no 127.0.0.2" : false) };
const USER = os.userInfo().username;
// The fixture's own agent-free config is the only identity; the parent's agent socket is dropped.
const CHILD_ENV = { PATH: process.env.PATH, HOME: process.env.HOME };

async function fixture(t, options) {
  const sshd = await startSshd(options);
  defer(t, () => sshd.stop());
  return sshd;
}

const accepting = (sshd) => ({
  isFocused: () => true,
  confirmRoutes: async () => true,
  confirmKey: async () => true,
  linkOptions: { env: CHILD_ENV, extraArgs: sshd.identityArgs },
});

async function rowWhenSettled(call, id) {
  const deadline = Date.now() + 15_000;
  for (;;) {
    const row = (await call("GET", "/api/systems")).body.systems.find((system) => system.id === id);
    if (row.state !== "connecting" || Date.now() > deadline) return row;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}

function regularFiles(dir) {
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir, { withFileTypes: true, recursive: true }).filter((entry) => entry.isFile()).map((entry) => path.join(entry.parentPath, entry.name));
}

const machineAt = (sshd, routes) => ({ kind: "ssh", label: "Studio", user: USER, port: sshd.port, routes });

test("add, ready by route name, connect, delete: nothing of the machine is left (MS14, MS16, MS17)", SKIP, async (t) => {
  const sshd = await fixture(t);
  const { call, dataDir, userDataDir } = await bootMachines(t, accepting(sshd));
  const added = await call("POST", "/api/systems", machineAt(sshd, [{ name: "Office", host: "127.0.0.1" }]));
  assert.equal(added.status, 201);
  const { id } = added.body.system;
  const row = await rowWhenSettled(call, id);
  assert.equal(row.state, "ready");
  assert.equal(row.route, "Office");

  const machines = path.join(dataDir, "machines");
  const knownHosts = path.join(machines, `${id}.known_hosts`);
  assert.equal(fs.statSync(machines).mode & 0o777, 0o700);
  assert.equal(fs.statSync(knownHosts).mode & 0o777, 0o600);
  for (const line of fs.readFileSync(knownHosts, "utf8").trim().split("\n")) assert.match(line, new RegExp(`^asap-${id} ssh-`));
  for (const file of regularFiles(dataDir)) {
    const text = fs.readFileSync(file, "latin1");
    for (const secret of ["127.0.0.1", sshd.dir, userDataDir, `"${USER}"`]) assert.equal(text.includes(secret), false, `${path.relative(dataDir, file)} holds a host, user or path in plaintext`);
  }

  assert.deepEqual(await call("POST", `/api/systems/${id}/connect`), { status: 200, body: { state: "ready", route: "Office" } });
  const pids = fs.readFileSync(path.join(machines, `${id}.pids`), "utf8").trim().split("\n").map(Number);
  assert.ok(pids.length > 0);

  assert.deepEqual(await call("DELETE", `/api/systems/${id}`), { status: 200, body: { ok: true } });
  assert.equal(fs.existsSync(knownHosts), false);
  assert.equal(fs.existsSync(path.join(machines, `${id}.pids`)), false);
  for (const pid of pids) assert.throws(() => process.kill(pid, 0), { code: "ESRCH" });
  assert.deepEqual((await call("GET", "/api/systems")).body.systems.filter((system) => system.kind === "ssh"), []);
  assert.equal((await call("POST", `/api/systems/${id}/connect`)).status, 404);
});

test("a dead first route and a live second: the machine is ready by the second route's name (MS33)", SKIP, async (t) => {
  const sshd = await fixture(t);
  const { call } = await bootMachines(t, accepting(sshd));
  const added = await call("POST", "/api/systems", machineAt(sshd, [{ name: "Office", host: "127.0.0.3" }, { name: "VPN", host: "127.0.0.1" }]));
  assert.equal(added.status, 201);
  const row = await rowWhenSettled(call, added.body.system.id);
  assert.equal(row.state, "ready");
  assert.equal(row.route, "VPN");
});

test("two routes that reach two different sshds: 409 routes_disagree and nothing is stored (MS15)", SECOND_LOOPBACK, async (t) => {
  const first = await fixture(t);
  const second = await fixture(t, { address: "127.0.0.2", port: first.port });
  const { call, dataDir } = await bootMachines(t, accepting(first));
  const answer = await call("POST", "/api/systems", machineAt(first, [{ name: "Office", host: "127.0.0.1" }, { name: "VPN", host: second.address }]));
  assert.equal(answer.status, 409);
  assert.equal(answer.body.error, "routes_disagree");
  assert.deepEqual((await call("GET", "/api/systems")).body.systems.filter((system) => system.kind === "ssh"), []);
  assert.deepEqual(regularFiles(path.join(dataDir, "machines")), []);
});
