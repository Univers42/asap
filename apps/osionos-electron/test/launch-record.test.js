"use strict";

// LP1 / QC1 on Linux: the launched-pid record. A fake /proc tree pins the rules (stat first,
// environ only for processes started after the launch, exactly one self-equal carrier); one case
// reads the real /proc with a child started the way gio-launch-desktop starts a program.

const { describe, it, before, after } = require("node:test");
const assert = require("node:assert/strict");
const { spawn } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { pathToFileURL } = require("node:url");

const load = () => import(pathToFileURL(path.join(__dirname, "..", "native", "launchRecord.mjs")).href);
const LINUX_ONLY = { skip: process.platform !== "linux" ? "reads /proc" : false };
const TOKEN = "tok-1";
let root;
let n = 0;

before(() => { root = fs.mkdtempSync(path.join(os.tmpdir(), "launch-record-")); });
after(() => fs.rmSync(root, { recursive: true, force: true }));

const put = (file, content) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, content); };
// stat fields after "comm": state ppid pgrp session tty tpgid flags ... field 22 = start time.
const statLine = (pid, { state = "S", start = 500, flags = 0, comm = "prog (x) y" } = {}) =>
  `${pid} (${comm}) ${state} 1 1 1 0 -1 ${flags} 0 0 0 0 0 0 0 0 20 0 1 0 ${start} 0 0\n`;

function fakeProc({ uptime = "6.00 1.00", bootId = "boot-a\n", procs = [] } = {}) {
  const dir = path.join(root, `proc${n++}`);
  put(path.join(dir, "uptime"), uptime);
  put(path.join(dir, "sys/kernel/random/boot_id"), bootId);
  for (const p of procs) {
    put(path.join(dir, String(p.pid), "stat"), statLine(p.pid, p));
    if (p.uid !== undefined) put(path.join(dir, String(p.pid), "status"), `Name:\tprog\nUid:\t${p.uid}\t0\t0\t0\n`);
    if (p.env === null) continue;
    const file = path.join(dir, String(p.pid), "environ");
    put(file, p.env === "unreadable" ? `ASAP_LAUNCH_TOKEN=${TOKEN}\0` : `${p.env.join("\0")}\0`);
    if (p.env === "unreadable") fs.chmodSync(file, 0);
  }
  return dir;
}
const own = (pid, token = TOKEN) => [`ASAP_LAUNCH_TOKEN=${token}`, `GIO_LAUNCHED_DESKTOP_FILE_PID=${pid}`];

describe("launch record (LP1, QC1)", LINUX_ONLY, () => {
  it("reads a stat line whose command name holds spaces and parentheses", async () => {
    const { parseStat } = await load();
    assert.deepEqual(parseStat(statLine(7, { state: "Z", start: 1234, flags: 0x200000 })), { state: "Z", start: 1234, kernel: true });
    assert.equal(parseStat("garbage"), null);
  });

  it("the launch tick is one tick before now, from /proc/uptime in hundredths", async () => {
    const { launchTick } = await load();
    assert.equal(await launchTick(fakeProc({ uptime: "12.34 5.00" })), 1233);
  });

  it("records the one process that carries the token with its own pid as the launcher's pid", async () => {
    const { recordLaunch } = await load();
    const procDir = fakeProc({ procs: [
      { pid: 40, start: 610, env: own(40) },
      { pid: 41, start: 620, env: own(40) },
      { pid: 42, start: 630, env: own(42, "other") },
    ] });
    const got = await recordLaunch({ id: "d1", name: "Kate", token: TOKEN, after: 599, procDir, waitMs: 0 });
    assert.deepEqual({ ...got.record }, { id: "d1", name: "Kate", pid: 40, start: 610, bootId: "boot-a", token: TOKEN, after: 599 });
    assert.ok(Object.isFrozen(got.record));
  });

  it("never takes a process started before the launch", async () => {
    const { recordLaunch } = await load();
    const early = fakeProc({ procs: [{ pid: 9, start: 100, env: own(9) }] });
    assert.deepEqual(await recordLaunch({ id: "d1", name: "Kate", token: TOKEN, after: 599, procDir: early, waitMs: 0 }), { handoff: "no_new_process" });
  });

  it("is a handoff with no self-equal carrier, with several, or when the only one is unreadable", async () => {
    const { recordLaunch } = await load();
    const args = { id: "d1", name: "Kate", token: TOKEN, after: 599, waitMs: 0 };
    const none = fakeProc({ procs: [{ pid: 41, start: 620, env: own(40) }] });
    assert.deepEqual(await recordLaunch({ ...args, procDir: none }), { handoff: "no_new_process" });
    const two = fakeProc({ procs: [{ pid: 40, start: 610, env: own(40) }, { pid: 43, start: 640, env: own(43) }] });
    assert.deepEqual(await recordLaunch({ ...args, procDir: two }), { handoff: "many_processes" });
    const hidden = fakeProc({ procs: [{ pid: 40, start: 610, env: "unreadable" }] });
    assert.deepEqual(await recordLaunch({ ...args, procDir: hidden }), { handoff: "no_new_process" });
  });

  it("keeps reading until the program has exec'd, up to the wait", async () => {
    const { recordLaunch } = await load();
    // The launcher (sh, gio-launch-desktop) carries the token before it execs with its own pid.
    const procDir = fakeProc({ procs: [{ pid: 40, start: 610, env: [`ASAP_LAUNCH_TOKEN=${TOKEN}`] }] });
    let reads = 0;
    const wait = async () => {
      if (++reads !== 2) return;
      put(path.join(procDir, "40", "environ"), own(40).join("\0"));
    };
    const got = await recordLaunch({ id: "d1", name: "Kate", token: TOKEN, after: 599, procDir, waitMs: 5000, wait });
    assert.equal(got.record.pid, 40);
  });

  it("answers at once when no process of the launch is left, without waiting out the wait (T-LP12a)", async () => {
    const { recordLaunch } = await load();
    let waits = 0;
    const wait = async () => { waits++; };
    const gone = fakeProc({ procs: [{ pid: 41, start: 620, env: ["X=1"] }] });
    const args = { id: "d1", name: "True", token: TOKEN, after: 599, waitMs: 5000, wait };
    assert.deepEqual(await recordLaunch({ ...args, procDir: gone }), { handoff: "no_new_process" });
    assert.equal(waits, 0);
    const hidden = fakeProc({ procs: [{ pid: 40, start: 610, env: "unreadable" }] });
    assert.deepEqual(await recordLaunch({ ...args, procDir: hidden }), { handoff: "no_new_process" });
    assert.ok(waits >= 50, "an unreadable carrier may still exec into the program, so it waits");
  });

  it("a record runs while its pid is there, not a zombie, with the same start time (LP4)", async () => {
    const { recordRuns } = await load();
    const procDir = fakeProc({ procs: [{ pid: 40, start: 610, env: own(40) }, { pid: 41, start: 620, state: "Z", env: null }] });
    const record = { pid: 40, start: 610 };
    assert.equal(await recordRuns(record, procDir), true);
    assert.equal(await recordRuns({ pid: 40, start: 611 }, procDir), false, "a reused pid");
    assert.equal(await recordRuns({ pid: 41, start: 620 }, procDir), false, "a zombie");
    assert.equal(await recordRuns({ pid: 44, start: 620 }, procDir), false, "gone");
  });

  it("a carrier is any token holder started after the launch; an unreadable environ counts, a kernel thread never (LP12)", async () => {
    const { carrierAlive } = await load();
    const record = { token: TOKEN, after: 599 };
    assert.equal(await carrierAlive(record, fakeProc({ procs: [{ pid: 41, start: 620, env: own(40) }] })), true, "a forked daemon");
    assert.equal(await carrierAlive(record, fakeProc({ procs: [{ pid: 41, start: 620, env: ["X=1"] }] })), false);
    assert.equal(await carrierAlive(record, fakeProc({ procs: [{ pid: 41, start: 620, env: "unreadable" }] })), true);
    assert.equal(await carrierAlive(record, fakeProc({ procs: [{ pid: 41, start: 620, flags: 0x200000, env: "unreadable" }] })), false);
    // An unreadable environ counts as alive, so false here proves the old one was never opened.
    assert.equal(await carrierAlive(record, fakeProc({ procs: [{ pid: 41, start: 100, env: "unreadable" }] })), false, "older than the launch");
  });

  it("another user's process is never a candidate: the launch runs as this user and sudo or pkexec drop the token", async () => {
    const { carrierAlive } = await load();
    const record = { token: TOKEN, after: 599 };
    const me = process.getuid();
    const hidden = (uid) => fakeProc({ procs: [{ pid: 41, start: 620, env: "unreadable", uid }] });
    assert.equal(await carrierAlive(record, hidden(me + 1)), false, "a root loop's sleep must not hold the find open");
    assert.equal(await carrierAlive(record, hidden(me)), true, "a non-dumpable process of this user (setuid sandbox: real uid kept)");
  });

  it("finds a real child started the way gio-launch-desktop starts a program, and times the scan (T-LP12c)", async (t) => {
    const { launchTick, readBootId, recordLaunch, carrierAlive } = await load();
    const after = await launchTick();
    const token = `real-${process.pid}-${Date.now()}`;
    const child = spawn("/bin/sh", ["-c", "export GIO_LAUNCHED_DESKTOP_FILE_PID=$$; exec sleep 30"], {
      env: { PATH: process.env.PATH, ASAP_LAUNCH_TOKEN: token }, stdio: "ignore",
    });
    t.after(() => child.kill("SIGKILL"));
    const got = await recordLaunch({ id: "d1", name: "Sleep", token, after, waitMs: 3000 });
    assert.equal(got.record?.pid, child.pid);
    assert.equal(got.record.bootId, await readBootId());
    const times = [];
    for (let i = 0; i < 40; i++) {
      const at = process.hrtime.bigint();
      assert.equal(await carrierAlive(got.record), true);
      times.push(Number(process.hrtime.bigint() - at) / 1e6);
    }
    times.sort((a, b) => a - b);
    t.diagnostic(`T-LP12c carrier scan p95 ${times[Math.ceil(times.length * 0.95) - 1].toFixed(2)} ms, p50 ${times[times.length >> 1].toFixed(2)} ms over ${times.length} scans, ${fs.readdirSync("/proc").filter((d) => /^\d+$/.test(d)).length} processes`);
  });
});
