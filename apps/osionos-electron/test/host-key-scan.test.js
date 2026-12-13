"use strict";
// The host keys a new machine answers with (DESIGN §4.2, ruling MS15): ssh-keyscan per route, in
// parallel, with no shell, a capped output and one 6 s kill for the whole scan. Anything that is
// not a well-formed key line of the three asked types makes the route read as unreachable.
const test = require("node:test");
const assert = require("node:assert/strict");
const { createFakeSpawn, stall } = require("./support/fake-ssh-child.js");
const { createFakeClock, flush } = require("./support/fake-clock.js");
const { startSshd, sshdSkipReason } = require("./support/sshd-fixture.js");
const { defer } = require("./support/defer.js");

const load = () => import("../native/hostKeyScan.mjs");
const ED = "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIDZUu+S7r1cAf+020w26EUpKY+8txxQ/Kz35q5zdtX56";
const EC = "ecdsa-sha2-nistp256 AAAAE2VjZHNhLXNoYTItbmlzdHAyNTYAAAAIbmlzdHAyNTYAAABBBA92nLGtTzTh7J41lGyGVXQstAoRIt1Js1Z1awxq5Fizukm84nLoG55palOemzHSXjuuuKyehLTEzxTbeziVjNY=";
const RSA = "ssh-rsa AAAAB3NzaC1yc2EAAAADAQABAAABAQC7";
const routes = (...hosts) => hosts.map((host, i) => ({ name: `R${i + 1}`, host }));
// Prints `text` on stdout and exits 0, the way ssh-keyscan reports the keys it read.
const prints = (text) => (child) => setImmediate(() => { child.stdout.write(text); child.exit(0); });
const byHost = (scripts) => (child, index, args) => scripts[args[args.length - 1]](child, index, args);

async function scan(scripts, { hosts = Object.keys(scripts), port = 22, clock = createFakeClock() } = {}) {
  const { scanHostKeys } = await load();
  const fake = createFakeSpawn(byHost(scripts));
  const done = scanHostKeys({ routes: routes(...hosts), port, spawn: fake.spawn, keyscanPath: "/usr/bin/ssh-keyscan", env: {}, timers: clock });
  return { fake, done, clock };
}

test("MS15: each route is scanned at once with the fixed argv, no shell, and its key lines are kept", async () => {
  const { fake, done } = await scan({
    "10.0.0.5": prints(`# 10.0.0.5:2222 SSH-2.0-OpenSSH_9.6\n[10.0.0.5]:2222 ${ED}\n[10.0.0.5]:2222 ${EC}\n[10.0.0.5]:2222 ${RSA}\n`),
    "nas.local": prints(`[nas.local]:2222 ${ED}\n`),
  }, { port: 2222 });
  assert.equal(fake.calls.length, 2, "both routes spawned before either answered");
  assert.deepEqual(fake.calls[0].args, ["-T", "4", "-p", "2222", "-t", "ed25519,ecdsa,rsa", "--", "10.0.0.5"]);
  assert.equal(fake.calls[0].command, "/usr/bin/ssh-keyscan");
  assert.equal(fake.calls[0].options.shell, undefined);
  assert.equal(fake.calls[0].options.windowsHide, true);
  assert.deepEqual(fake.calls[0].options.stdio, ["ignore", "pipe", "ignore"]);
  assert.deepEqual(await done, [
    { name: "R1", result: "keys", keys: [ED, EC, RSA] },
    { name: "R2", result: "keys", keys: [ED] },
  ]);
});

const MALFORMED = [
  ["a type that was not asked", "h ssh-dss AAAAB3NzaC1kc3MAAAA=\n"],
  ["an sk type", "h sk-ssh-ed25519@openssh.com AAAAGnNrLXNzaC1lZDI1NTE5QG9wZW5zc2guY29t\n"],
  ["a fourth field", `h ${ED} comment\n`],
  ["a blob of another type", `h ssh-rsa ${ED.split(" ")[1]}\n`],
  ["a blob that is not base64", "h ssh-ed25519 AAAA$$$$\n"],
  ["a truncated blob", "h ssh-ed25519 AAAAC3\n"],
  ["a good line then garbage", `h ${ED}\nProxyCommand evil\n`],
  ["no key at all", "# h:22 SSH-2.0-OpenSSH_9.6\n"],
  ["nothing", ""],
];

test("MS15: a route that prints anything but well-formed key lines of the three types is unreachable", async () => {
  for (const [name, text] of MALFORMED) {
    const { done } = await scan({ h: prints(text) });
    assert.deepEqual(await done, [{ name: "R1", result: "unreachable" }], name);
  }
});

test("MS15: output past the cap kills that route's child and reads as unreachable", async () => {
  const { scanHostKeys, SCAN_LIMITS } = await load();
  const fake = createFakeSpawn((child) => setImmediate(() => child.stdout.write(`h ${ED}\n`.repeat(Math.ceil(SCAN_LIMITS.outputCap / 60) + 10))));
  const result = await scanHostKeys({ routes: routes("h"), spawn: fake.spawn, keyscanPath: "/k", env: {}, timers: createFakeClock() });
  assert.deepEqual(result, [{ name: "R1", result: "unreachable" }]);
  assert.deepEqual(fake.calls[0].child.signals, ["SIGKILL"]);
});

test("MS15: at 6 s the whole scan ends; a route still silent is killed and reads as timeout", async () => {
  const clock = createFakeClock();
  const { fake, done } = await scan({ quick: prints(`quick ${ED}\n`), slow: stall() }, { clock });
  let settled = false;
  done.then(() => { settled = true; });
  await clock.advance(5999);
  assert.equal(settled, false);
  await clock.advance(1);
  assert.deepEqual(await done, [{ name: "R1", result: "keys", keys: [ED] }, { name: "R2", result: "timeout" }]);
  assert.deepEqual(fake.calls[1].child.signals, ["SIGKILL"]);
  assert.equal(clock.pending(), 0);
});

test("a missing ssh-keyscan, a spawn that throws and a child that errors are all unreachable", async () => {
  const { scanHostKeys } = await load();
  const base = { routes: routes("h"), env: {}, timers: createFakeClock() };
  let spawned = 0;
  assert.deepEqual(await scanHostKeys({ ...base, keyscanPath: null, spawn: () => { spawned += 1; } }), [{ name: "R1", result: "unreachable" }]);
  assert.equal(spawned, 0);
  const throws = () => { throw Object.assign(new Error("spawn ENOENT"), { code: "ENOENT" }); };
  assert.deepEqual(await scanHostKeys({ ...base, keyscanPath: "/k", spawn: throws }), [{ name: "R1", result: "unreachable" }]);
  const errors = createFakeSpawn((child) => setImmediate(() => { child.emit("error", new Error("EACCES")); child.exit(null, "SIGKILL"); }));
  assert.deepEqual(await scanHostKeys({ ...base, keyscanPath: "/k", spawn: errors.spawn }), [{ name: "R1", result: "unreachable" }]);
  await flush();
});

test("MS15: the real ssh-keyscan reads the fixture's host key through the same argv", { skip: sshdSkipReason() ?? (!require("node:fs").existsSync("/usr/bin/ssh-keyscan") && "/usr/bin/ssh-keyscan missing") }, async (t) => {
  const sshd = await startSshd();
  defer(t, sshd.stop);
  const { scanHostKeys } = await load();
  const result = await scanHostKeys({ routes: routes("127.0.0.1"), port: sshd.port });
  assert.deepEqual(result, [{ name: "R1", result: "keys", keys: [sshd.hostKeyLine] }]);
});
