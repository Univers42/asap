"use strict";
// The router child never outlives ASAP's main process (finding ZF-02, ruling apps-one-runtime
// OR38(c)): a stand-in main (lifetime-parent.mjs) runs the real createRouterChild and is SIGKILLed.
// The parts on their own: child-lifetime.test.js.
const { it } = require("node:test");
const assert = require("node:assert/strict");
const { spawn } = require("node:child_process");
const { once } = require("node:events");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const readline = require("node:readline");
const { pathToFileURL } = require("node:url");

// Caveat: these read /proc, so they run on Linux only. The Mac half (same /bin/sh watchdog, ps and
// sysctl identity, sweep with a decoy) was run by hand over ssh on 2026-12-18, macOS 27.2: group
// empty 40-48 ms after SIGKILL of main, 4/4. The setsid escape was not run there; no macOS runner repeats it.
const noProc = process.platform !== "linux" && "reads /proc; the macOS half is run by hand (no macOS runner)";
const GRACE_MS = 5000;

const childModule = () => import(pathToFileURL(path.join(__dirname, "..", "native", "routerChild.mjs")).href);
const statOf = (pid) => { try { const t = fs.readFileSync(`/proc/${pid}/stat`, "utf8"); return t.slice(t.lastIndexOf(")") + 2).split(" "); } catch { return null; } };
// Every process in the group, zombies included: a zombie is still a process ASAP left (OR38(d)).
const group = (pgid) => fs.readdirSync("/proc").filter((p) => /^\d+$/.test(p)).filter((p) => statOf(p)?.[2] === String(pgid)).map(Number);
const alive = (pid) => { const stat = statOf(pid); return stat !== null && stat[0] !== "Z"; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function waitFor(done, ms = GRACE_MS) {
  const t0 = Date.now();
  while (!done()) { if (Date.now() - t0 > ms) return null; await sleep(10); }
  return Date.now() - t0;
}

// The stand-in router starts one child in its group and one that calls setsid, writes the pids
// where the test finds them, then answers /v1/health.
function family(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "router-lifetime-"));
  const binary = path.join(dir, "fake-router");
  fs.writeFileSync(binary, `#!${process.execPath}
const { spawn } = require("node:child_process");
const fs = require("node:fs");
const inGroup = spawn("sleep", ["60"], { stdio: "ignore" }).pid;
const escaped = spawn("sleep", ["60"], { stdio: "ignore", detached: true }).pid;
fs.mkdirSync(process.env.NANO_DATA_DIR, { recursive: true });
fs.writeFileSync(require("node:path").join(process.env.NANO_DATA_DIR, "pids.json"), JSON.stringify({ pid: process.pid, inGroup, escaped }));
require("node:http").createServer((q, r) => r.end("ok")).listen(Number(process.env.DATA_PLANE_ROUTER_PORT), "127.0.0.1");\n`, { mode: 0o700 });
  const strays = [];
  t.after(() => {
    for (const pid of strays) { try { process.kill(pid, "SIGKILL"); } catch { /* already gone */ } }
    fs.rmSync(dir, { recursive: true, force: true });
  });
  return { dir, binary, dataDir: path.join(dir, "data"), strays };
}

async function startMain({ binary, dataDir, strays }) {
  const main = spawn(process.execPath, [path.join(__dirname, "lifetime-parent.mjs"), binary, dataDir], { stdio: ["ignore", "pipe", "inherit"] });
  strays.push(main.pid);
  const [line] = await once(readline.createInterface({ input: main.stdout }), "line");
  const pids = { ...JSON.parse(line), ...JSON.parse(fs.readFileSync(path.join(dataDir, "router", "pids.json"), "utf8")) };
  strays.push(pids.second, pids.pid, pids.inGroup, pids.escaped);
  return { main, pids };
}

it("main SIGKILLed: the router's whole group is gone within 5 s, a later child is not the watchdog's", { skip: noProc, timeout: 30000 }, async (t) => {
  const setup = family(t);
  const { main, pids } = await startMain(setup);
  assert.ok(group(pids.pid).length >= 3, "router, its child and the watchdog reader share the router's group");
  const t0 = Date.now();
  main.kill("SIGKILL");
  const emptied = await waitFor(() => group(pids.pid).length === 0);
  assert.notEqual(emptied, null, `still there after ${GRACE_MS} ms: ${group(pids.pid)}`);
  t.diagnostic(`router group empty ${Date.now() - t0} ms after SIGKILL of main`);
  assert.equal(alive(pids.inGroup), false, "the router's child went with its group");
  // The second child started after the router: it never held main's end of the watchdog socket.
  assert.equal(alive(pids.second), true, "the second child is untouched");
  // Documented: a grandchild that calls setsid leaves the group and outlives main (the router starts none).
  assert.equal(alive(pids.escaped), true, "setsid escapes the group kill");
  assert.equal(fs.existsSync(path.join(setup.dataDir, "children", "router.json")), true, "a crash leaves the record for the next start");
});

it("a SIGKILLed watchdog leaves the router running, and the next router child sweeps it before anything starts", { skip: noProc, timeout: 30000 }, async (t) => {
  const setup = family(t);
  const { main, pids } = await startMain(setup);
  const reader = group(pids.pid).find((p) => p !== pids.pid && p !== pids.inGroup);
  assert.ok(reader, "the watchdog reader is in the router's group");
  process.kill(reader, "SIGKILL");
  main.kill("SIGKILL");
  await once(main, "exit");
  await sleep(300);
  assert.equal(alive(pids.pid), true, "documented: without its reader the router outlives main");
  const { createRouterChild } = await childModule();
  const next = createRouterChild({ binary: setup.binary, dataDir: setup.dataDir });
  t.after(() => next.stop());
  const ms = await waitFor(() => group(pids.pid).length === 0);
  assert.notEqual(ms, null, `the sweep left ${group(pids.pid)}`);
  t.diagnostic(`swept in ${ms} ms`);
  assert.equal(fs.existsSync(path.join(setup.dataDir, "children", "router.json")), false);
});

it("the record names the running router, and stop() removes it and leaves no watchdog behind", { skip: noProc, timeout: 30000 }, async (t) => {
  const { createRouterChild } = await childModule();
  const { readIdentity } = await import(pathToFileURL(path.join(__dirname, "..", "native", "childLifetime.mjs")).href);
  const setup = family(t);
  const router = createRouterChild({ binary: setup.binary, dataDir: setup.dataDir, readyTimeoutMs: 5000 });
  t.after(() => router.stop());
  await router.setMounts([{ id: "m", engine: "sqlite", dsn: "x" }]);
  const pids = JSON.parse(fs.readFileSync(path.join(setup.dataDir, "router", "pids.json"), "utf8"));
  setup.strays.push(pids.pid, pids.inGroup, pids.escaped);
  const record = path.join(setup.dataDir, "children", "router.json");
  assert.notEqual(await waitFor(() => fs.existsSync(record), 2000), null, "the record is written");
  assert.deepEqual(JSON.parse(fs.readFileSync(record, "utf8")), { pid: pids.pid, ...(await readIdentity(pids.pid)) });
  await router.stop();
  assert.notEqual(await waitFor(() => group(pids.pid).length === 0), null, `left ${group(pids.pid)}`);
  assert.notEqual(await waitFor(() => !fs.existsSync(record), 2000), null, "a clean stop removes the record");
});
