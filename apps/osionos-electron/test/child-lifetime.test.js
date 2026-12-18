"use strict";
// The lifetime guard's parts (native/childLifetime.mjs, ruling apps-one-runtime OR38(c)): the record
// a start leaves and the sweep the next start runs. The real router under it: router-lifetime.test.js.
const { it } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { pathToFileURL } = require("node:url");

const lifetime = () => import(pathToFileURL(path.join(__dirname, "..", "native", "childLifetime.mjs")).href);
const scratch = (t) => { const dir = fs.mkdtempSync(path.join(os.tmpdir(), "child-lifetime-")); t.after(() => fs.rmSync(dir, { recursive: true, force: true })); return dir; };
const IDENTITY = { start: "7212185", boot: "7021c2a3-3eb0-449e-9fdc-7114cb945d57" };
const spies = (identity) => {
  const asked = [];
  const killed = [];
  return { asked, killed, identify: async (pid) => { asked.push(pid); return identity; }, kill: (pid, signal) => { killed.push([pid, signal]); } };
};
const noIdentity = !["linux", "darwin"].includes(process.platform) && "no process identity off Linux and macOS (OR38 covers those two)";

it("no record: the sweep reads one missing file and asks nothing more (OR38(a))", async (t) => {
  const { sweepRecord } = await lifetime();
  const spy = spies(IDENTITY);
  assert.deepEqual(await sweepRecord(path.join(scratch(t), "children", "router.json"), spy), []);
  assert.deepEqual([spy.asked, spy.killed], [[], []]);
});

it("a record whose pid, start time and boot id all match kills that process group and is removed", async (t) => {
  const { sweepRecord } = await lifetime();
  const file = path.join(scratch(t), "router.json");
  fs.writeFileSync(file, JSON.stringify({ pid: 4242, ...IDENTITY }));
  const spy = spies(IDENTITY);
  assert.deepEqual(await sweepRecord(file, spy), [4242]);
  assert.deepEqual(spy.killed, [[-4242, "SIGKILL"]]);
  assert.equal(fs.existsSync(file), false);
});

it("a decoy holding the recorded pid survives: another start time, another boot, or no process", async (t) => {
  const { sweepRecord } = await lifetime();
  const file = path.join(scratch(t), "router.json");
  for (const now of [{ ...IDENTITY, start: "7212186" }, { ...IDENTITY, boot: "another-boot" }, null]) {
    fs.writeFileSync(file, JSON.stringify({ pid: 4242, ...IDENTITY }));
    const spy = spies(now);
    assert.deepEqual(await sweepRecord(file, spy), [], JSON.stringify(now));
    assert.deepEqual([spy.asked, spy.killed], [[4242], []]);
    assert.equal(fs.existsSync(file), false, "a spent record is removed either way");
  }
});

it("a malformed record is ignored and removed, and pid 0 or 1 is never signalled", async (t) => {
  const { sweepRecord } = await lifetime();
  const file = path.join(scratch(t), "router.json");
  const bad = ["not json", "null", "[]", "{}", JSON.stringify({ pid: 4242 }), JSON.stringify({ pid: 4242, start: "", boot: "b" }),
    JSON.stringify({ pid: 4242, start: 7, boot: "b" }), JSON.stringify({ pid: "4242; rm -rf ~", ...IDENTITY }), JSON.stringify({ pid: 42.5, ...IDENTITY }),
    JSON.stringify({ pid: -4242, ...IDENTITY }), JSON.stringify({ pid: 0, ...IDENTITY }), JSON.stringify({ pid: 1, ...IDENTITY })];
  for (const text of bad) {
    fs.writeFileSync(file, text);
    const spy = spies(IDENTITY);
    assert.deepEqual(await sweepRecord(file, spy), [], text);
    assert.deepEqual(spy.killed, [], text);
    assert.equal(fs.existsSync(file), false, text);
  }
});

it("statStartTime reads field 22 even when the process name holds ') ' and spaces", async () => {
  const { statStartTime } = await lifetime();
  const rest = "S 1 2 3 0 -1 4194304 100 0 0 0 0 0 0 0 20 0 1 0 7212185 3219456 450";
  assert.equal(statStartTime(`3878305 (head) ${rest}`), "7212185");
  assert.equal(statStartTime(`3878305 (a) b (c) ${rest}`), "7212185");
  assert.equal(statStartTime("3878305 (cut"), null);
});

it("bootSeconds reads sec from macOS kern.boottime, never usec", async () => {
  const { bootSeconds } = await lifetime();
  assert.equal(bootSeconds("{ sec = 1797525760, usec = 672576 } Thu Dec 17 17:42:40 2026\n"), "1797525760");
  assert.equal(bootSeconds("{ usec = 672576 }"), null);
});

it("recordProcess writes pid, start and boot owner-only, and writes nothing it cannot identify", async (t) => {
  const { recordProcess } = await lifetime();
  const dir = scratch(t);
  const file = path.join(dir, "children", "router.json");
  for (const pid of [undefined, 0, 1, -3, 4.5]) {
    await recordProcess(file, pid, spies(IDENTITY));
  }
  await recordProcess(file, 4242, spies(null));
  assert.equal(fs.existsSync(path.join(dir, "children")), false);
  await recordProcess(file, 4242, spies(IDENTITY));
  assert.deepEqual(JSON.parse(fs.readFileSync(file, "utf8")), { pid: 4242, ...IDENTITY });
  if (process.platform !== "win32") {
    assert.equal(fs.statSync(file).mode & 0o777, 0o600);
    assert.equal(fs.statSync(path.dirname(file)).mode & 0o777, 0o700);
  }
});

it("watchedCommand puts the watchdog shell in front on macOS and Linux and nothing on Windows", async () => {
  const { watchedCommand, WATCHDOG_SCRIPT } = await lifetime();
  assert.equal(WATCHDOG_SCRIPT, 'exec 3<&0; (read -r _; kill -s KILL -- -$$) <&3 3<&- & exec "$0" "$@" </dev/null 3<&-');
  for (const platform of ["linux", "darwin"]) {
    assert.deepEqual(watchedCommand("/bin/sh", ["-c", "x", "/r"], platform), { command: "/bin/sh", args: ["-c", WATCHDOG_SCRIPT, "/bin/sh", "-c", "x", "/r"], detached: true, stdin: "pipe" });
  }
  assert.deepEqual(watchedCommand("C:\\r.exe", [], "win32"), { command: "C:\\r.exe", args: [], detached: false, stdin: "ignore" });
});

it("readIdentity names a live process and nothing for a pid no process holds", { skip: noIdentity }, async () => {
  const { readIdentity } = await lifetime();
  const self = await readIdentity(process.pid);
  assert.match(self.start, process.platform === "linux" ? /^\d+$/ : /^\w{3} \w{3} [ \d]\d \d\d:\d\d:\d\d \d{4}$/);
  assert.match(self.boot, process.platform === "linux" ? /^[0-9a-f-]{36}$/ : /^\d+$/);
  assert.deepEqual(await readIdentity(process.pid), self, "stable across reads");
  assert.equal(await readIdentity(2 ** 30 + 7), null);
  assert.equal(await readIdentity(process.pid, "win32"), null);
});

it("the real sweep spares a live decoy under the recorded pid and kills the recorded process group", { skip: noIdentity }, async (t) => {
  const { spawn } = require("node:child_process");
  const { readIdentity, recordProcess, sweepRecord } = await lifetime();
  const file = path.join(scratch(t), "router.json");
  const leader = spawn("sleep", ["60"], { detached: true, stdio: "ignore" });
  t.after(() => { try { process.kill(-leader.pid, "SIGKILL"); } catch { /* already gone */ } });
  const gone = new Promise((resolve) => leader.once("exit", (_code, signal) => resolve(signal)));
  const identity = await readIdentity(leader.pid);
  fs.writeFileSync(file, JSON.stringify({ pid: leader.pid, ...identity, start: `${identity.start}0` }));
  assert.deepEqual(await sweepRecord(file), []);
  assert.equal(leader.exitCode ?? leader.signalCode, null, "the decoy is alive");
  await recordProcess(file, leader.pid);
  assert.deepEqual(await sweepRecord(file), [leader.pid]);
  assert.equal(await gone, "SIGKILL");
});
