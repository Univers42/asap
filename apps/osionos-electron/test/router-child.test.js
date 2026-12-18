"use strict";
// The router child sees only the listed parent variables (routerChild.mjs): a parent secret never
// reaches the process that dials the owner's databases.
const { it } = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const { pathToFileURL } = require("node:url");

it("childEnv keeps only the listed parent variables plus the child's own", async () => {
  const { childEnv } = await import(pathToFileURL(path.join(__dirname, "..", "native", "routerChild.mjs")).href);
  const env = childEnv({ OWN: "1" }, { PATH: "/bin", HOME: "/h", SERVICE_ROLE_KEY: "leak", OSIONOS_X: "leak", AWS_SECRET: "leak" });
  assert.deepEqual(env, { PATH: "/bin", HOME: "/h", OWN: "1" });
});

it("forgetStaleKeys removes the key store a previous launch left, and nothing else", async () => {
  const fs = require("node:fs");
  const os = require("node:os");
  const { forgetStaleKeys } = await import(pathToFileURL(path.join(__dirname, "..", "native", "routerChild.mjs")).href);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "router-keys-"));
  for (const name of ["nano_meta.db", "nano_meta.db-wal", "nano_meta.db-shm", "main.db"]) fs.writeFileSync(path.join(dir, name), "x");
  forgetStaleKeys(dir);
  forgetStaleKeys(path.join(dir, "absent"));
  assert.deepEqual(fs.readdirSync(dir), ["main.db"]);
  fs.rmSync(dir, { recursive: true });
});

// The stand-in router is a /bin/sh script, which Windows cannot start (spawn EFTYPE, CI run
// 48819304748); routerChild.mjs has no platform branch, so the other systems cover it.
const noShellScripts = process.platform === "win32" && "the stand-in router is a /bin/sh script";
it("passes the unverified-certificate switch to the router only when the caller's rule says yes, and logs which", { skip: noShellScripts }, async () => {
  const fs = require("node:fs");
  const os = require("node:os");
  const { createRouterChild } = await import(pathToFileURL(path.join(__dirname, "..", "native", "routerChild.mjs")).href);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "router-tls-"));
  const binary = path.join(dir, "fake-router.sh");
  fs.writeFileSync(binary, "#!/bin/sh\necho \"switch=${DATA_PLANE_TLS_INSECURE:-unset} journal=${DATA_PLANE_SQLITE_PRESERVE_JOURNAL:-unset} window=${DATA_PLANE_WINDOW:-unset}\"\n", { mode: 0o700 });
  for (const [answer, expected, words] of [[true, "switch=1", "accepted unverified"], [false, "switch=unset", "certificates verified"]]) {
    const router = createRouterChild({ binary, dataDir: path.join(dir, String(answer)), readyTimeoutMs: 600, acceptsUnverifiedSqlServer: () => answer });
    await assert.rejects(router.setMounts([{ id: "m", engine: "mssql", dsn: "mssql://x" }]), /did not answer/);
    const log = fs.readFileSync(path.join(dir, String(answer), "logs", "router.log"), "utf8");
    assert.match(log, new RegExp(expected));
    assert.match(log, new RegExp(words));
    assert.match(log, /journal=1/);
    assert.match(log, /window=1/);
    assert.doesNotMatch(log, /mssql:\/\//);
  }
  fs.rmSync(dir, { recursive: true });
});

it("starts the router again with the same databases when it dies, and not after a stop", { skip: noShellScripts }, async () => {
  const fs = require("node:fs");
  const os = require("node:os");
  const { createRouterChild } = await import(pathToFileURL(path.join(__dirname, "..", "native", "routerChild.mjs")).href);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "router-revive-"));
  const binary = path.join(dir, "fake-router.js");
  fs.writeFileSync(binary, `#!${process.execPath}
require("node:http").createServer((q, r) => { if (q.url === "/die") process.exit(1); r.end(process.env.NANO_MOUNTS); })
  .listen(Number(process.env.DATA_PLANE_ROUTER_PORT), "127.0.0.1");\n`, { mode: 0o700 });
  const router = createRouterChild({ binary, dataDir: path.join(dir, "data"), readyTimeoutMs: 5000 });
  const up = async () => { try { return (await fetch(`${router.url()}/v1/health`)).ok; } catch { return false; } };
  const until = async (want) => { for (let i = 0; i < 50 && (await up()) !== want; i += 1) await new Promise((r) => setTimeout(r, 100)); return up(); };
  try {
    await router.setMounts([{ id: "m", engine: "sqlite", dsn: "x" }]);
    const origin = router.url();
    await fetch(`${origin}/die`).catch(() => {});
    assert.equal(await until(true), true, "the router came back");
    assert.equal(router.url(), origin);
    assert.match(await (await fetch(`${origin}/v1/health`)).text(), /"m"/);
    await router.stop();
    assert.equal(await until(false), false);
    await new Promise((r) => setTimeout(r, 400));
    assert.equal(router.url(), null, "a stopped router stays stopped");
  } finally { await router.stop(); fs.rmSync(dir, { recursive: true }); }
});

it("turns the sorted-order cache on only when asked, with its spill directory beside the router's data", async () => {
  const fs = require("node:fs");
  const os = require("node:os");
  const { orderIndexEnv } = await import(pathToFileURL(path.join(__dirname, "..", "native", "routerChild.mjs")).href);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "router-order-"));
  assert.deepEqual(orderIndexEnv(dir, {}), {});
  assert.equal(fs.existsSync(path.join(dir, "router")), false);
  const spill = path.join(dir, "router", "tmp");
  assert.deepEqual(orderIndexEnv(dir, { ASAP_ORDER_INDEX: "1" }), { DATA_PLANE_ORDER_INDEX: "1", SQLITE_TMPDIR: spill });
  assert.equal(fs.statSync(spill).isDirectory(), true);
  fs.rmSync(dir, { recursive: true });
});

// Ruling offer-no-dead-end ND10–ND12: on macOS and Linux the router starts through /bin/sh, which
// raises the soft open-file limit to 4096 and then execs it, so the child is the router itself.
const childModule = () => import(pathToFileURL(path.join(__dirname, "..", "native", "routerChild.mjs")).href);
const noProc = process.platform !== "linux" && "reads /proc";

it("childEnv never passes ENV, BASH_ENV or an exported shell function, which sh would run before exec (ND11)", async () => {
  const { childEnv } = await childModule();
  const env = childEnv({}, { PATH: "/bin", ENV: "/tmp/x", BASH_ENV: "/tmp/y", "BASH_FUNC_x%%": "() { id; }" });
  assert.deepEqual(env, { PATH: "/bin" });
});

it("hands the binary to the shell as argv[2] only, with the script as a constant (ND10, ND12)", async () => {
  const { EventEmitter } = require("node:events");
  const fs = require("node:fs");
  const os = require("node:os");
  const { createRouterChild, ROUTER_SCRIPT } = await childModule();
  const { WATCHDOG_SCRIPT } = await import(pathToFileURL(path.join(__dirname, "..", "native", "childLifetime.mjs")).href);
  assert.equal(ROUTER_SCRIPT, '[ "$(ulimit -Sn)" -lt 4096 ] 2>/dev/null && ulimit -Sn 4096; echo "router fd limit: $(ulimit -Sn)" >&2; exec "$0"');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "router-stub-"));
  const binary = path.join(dir, "my $(id) router");
  const calls = [];
  const spawnProcess = (command, args, options) => {
    calls.push({ command, args, options });
    const fake = Object.assign(new EventEmitter(), { kill() {}, exitCode: null, signalCode: null });
    setImmediate(() => fake.emit("exit", 127, null));
    return fake;
  };
  // The watchdog shell (childLifetime.mjs) execs the limit shell, which execs the router.
  const unix = ["/bin/sh", ["-c", WATCHDOG_SCRIPT, "/bin/sh", "-c", ROUTER_SCRIPT, binary], true, "pipe"];
  for (const [platform, command, args, detached, stdin] of [["linux", ...unix], ["darwin", ...unix], ["win32", binary, [], false, "ignore"]]) {
    calls.length = 0;
    const router = createRouterChild({ binary, dataDir: path.join(dir, platform), readyTimeoutMs: 2000, spawnProcess, platform });
    await assert.rejects(router.setMounts([{ id: "m", engine: "sqlite", dsn: "x" }]), /code 127/);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].command, command, platform);
    assert.deepEqual(calls[0].args, args, platform);
    assert.equal(calls[0].options.shell, undefined);
    assert.equal(calls[0].options.detached, detached, platform);
    assert.equal(calls[0].options.stdio[0], stdin, platform);
  }
  assert.throws(() => createRouterChild({ binary: "router/nano-router", dataDir: dir }), /absolute/);
  assert.throws(() => createRouterChild({ binary: "-x", dataDir: dir }), /absolute/);
  fs.rmSync(dir, { recursive: true });
});

it("the script raises a 1024 soft limit to 4096 before it execs (ND10)", { skip: noShellScripts }, () => {
  const { spawnSync } = require("node:child_process");
  return childModule().then(({ ROUTER_SCRIPT }) => {
    const rawHard = spawnSync("/bin/sh", ["-c", "ulimit -Hn"], { encoding: "utf8" }).stdout.trim();
    const hard = rawHard === "unlimited" ? Infinity : Number(rawHard);
    if (!(hard >= 4096)) return assert.fail(`this machine's hard limit ${rawHard} is under 4096`);
    const parent = 'ulimit -Sn 1024; echo "parent: $(ulimit -Sn)" >&2; exec /bin/sh -c "$1" /usr/bin/true';
    const run = spawnSync("/bin/sh", ["-c", parent, "sh", ROUTER_SCRIPT], { encoding: "utf8", timeout: 5000 });
    assert.equal(run.status, 0);
    assert.match(run.stderr, /parent: 1024\nrouter fd limit: 4096\n/);
    // A hard limit of 1024 cannot be raised: the router still starts, and the log says 1024.
    const capped = 'ulimit -n 1024; exec /bin/sh -c "$1" /bin/echo';
    const low = spawnSync("/bin/sh", ["-c", capped, "sh", ROUTER_SCRIPT], { encoding: "utf8", timeout: 5000 });
    assert.equal(low.status, 0);
    assert.match(low.stderr, /router fd limit: 1024\n/);
    assert.equal(low.stdout, "\n", "exec ran after the failed raise");
  });
});

it("runs a router whose path holds a space, $, a backtick and ;, as the router itself, and stop leaves nothing (ND10)", { skip: noProc }, async () => {
  const fs = require("node:fs");
  const os = require("node:os");
  const { createRouterChild } = await childModule();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "router ugly $HOME `id`;x "));
  const binary = path.join(dir, "fake-router");
  fs.writeFileSync(binary, `#!${process.execPath}
const fs = require("node:fs");
const comm = fs.readFileSync("/proc/self/comm", "utf8").trim();
const exe = fs.readlinkSync("/proc/self/exe");
require("node:http").createServer((q, r) => r.end(JSON.stringify({ pid: process.pid, ppid: process.ppid, comm, exe })))
  .listen(Number(process.env.DATA_PLANE_ROUTER_PORT), "127.0.0.1");\n`, { mode: 0o700 });
  const router = createRouterChild({ binary, dataDir: path.join(dir, "data"), readyTimeoutMs: 5000 });
  try {
    await router.setMounts([{ id: "m", engine: "sqlite", dsn: "x" }]);
    const seen = await (await fetch(`${router.url()}/v1/health`)).json();
    // node names its main thread "node-MainThread", so the binary proves the exec, not the name.
    assert.doesNotMatch(seen.comm, /^(sh|bash|dash)$/);
    assert.equal(seen.exe, fs.realpathSync(process.execPath), "the shell exec'd the router");
    assert.equal(seen.ppid, process.pid, "no shell left in between");
    const log = fs.readFileSync(path.join(dir, "data", "logs", "router.log"), "utf8");
    assert.ok(Number(/router fd limit: (\d+)/.exec(log)?.[1]) >= 4096, log);
    await router.stop();
    assert.throws(() => process.kill(seen.pid, 0), { code: "ESRCH" });
  } finally { await router.stop(); fs.rmSync(dir, { recursive: true }); }
});

it("a missing router binary rejects with code 127 and leaves no process behind (ND10)", { skip: noProc }, async () => {
  const fs = require("node:fs");
  const os = require("node:os");
  const { createRouterChild } = await childModule();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "router-missing-"));
  const statOf = (p) => { try { return fs.readFileSync(`/proc/${p}/stat`, "utf8").replace(/^.*\) /, "").split(" "); } catch { return null; } };
  const children = () => fs.readdirSync("/proc").filter((p) => /^\d+$/.test(p)).filter((p) => {
    const stat = statOf(p); // a process may end between the listing and the read
    return stat !== null && Number(stat[1]) === process.pid && stat[0] !== "Z";
  });
  const before = children();
  const router = createRouterChild({ binary: path.join(dir, "absent"), dataDir: path.join(dir, "data"), readyTimeoutMs: 3000 });
  await assert.rejects(router.setMounts([{ id: "m", engine: "sqlite", dsn: "x" }]), /code 127/);
  assert.deepEqual(children().filter((p) => !before.includes(p)), []);
  fs.rmSync(dir, { recursive: true });
});

it("stop() sends SIGKILL after stopGraceMs when SIGTERM is ignored, clears timer on early exit, and killNow() skips stopped children", async () => {
  const { EventEmitter } = require("node:events");
  const fs = require("node:fs");
  const http = require("node:http");
  const os = require("node:os");
  const { createRouterChild } = await childModule();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "router-stop-grace-"));
  const binary = path.join(dir, "fake-router");
  const runCase = async (ignoreTerm) => {
    const signals = [];
    let health = null;
    const spawnProcess = (_cmd, _args, options) => {
      const fake = Object.assign(new EventEmitter(), {
        exitCode: null,
        signalCode: null,
        kill(sig) {
          signals.push(sig);
          if (sig === "SIGKILL" || !ignoreTerm) {
            fake.signalCode = sig;
            setImmediate(() => fake.emit("exit", null, sig));
          }
        },
      });
      health = http.createServer((_q, r) => r.end("ok"));
      health.listen(Number(options.env.DATA_PLANE_ROUTER_PORT), "127.0.0.1");
      return fake;
    };
    const router = createRouterChild({ binary, dataDir: path.join(dir, String(ignoreTerm)), readyTimeoutMs: 2000, stopGraceMs: 20, spawnProcess });
    router.killNow();
    try {
      await router.setMounts([{ id: "m", engine: "sqlite", dsn: "x" }]);
      await router.stop();
      await new Promise((r) => setTimeout(r, 50));
      router.killNow();
    } finally {
      if (health) { health.closeAllConnections(); health.close(); }
    }
    return signals;
  };
  try {
    assert.deepEqual(await runCase(true), ["SIGTERM", "SIGKILL"]);
    assert.deepEqual(await runCase(false), ["SIGTERM"]);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
