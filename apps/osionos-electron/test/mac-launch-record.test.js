"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");

const load = () => import("../native/macLaunchRecord.mjs");
const APP = "/Applications/Calc.app";
const EXE = `${APP}/Contents/MacOS/Calc`;
const row = (pid, comm, start = "Wed Dec 17 09:12:03 2026") => ({ pid, start, comm });

// readPs answers the queued lists in turn; the last one repeats.
function fakePs(lists) {
  let i = 0;
  return async () => lists[Math.min(i++, lists.length - 1)];
}
const noWait = async () => {};
const started = () => { let n = 0; const start = async () => { n += 1; return { ok: true }; }; start.count = () => n; return start; };

test("parsePs reads pid, lstart and a path with spaces; junk lines are skipped", async () => {
  const { parsePs } = await load();
  const rows = parsePs("  412 Wed Dec  7 09:12:03 2026     /Applications/My App.app/Contents/MacOS/My App\nnot a row\n");
  assert.deepEqual(rows, [{ pid: 412, start: "Wed Dec 7 09:12:03 2026", comm: "/Applications/My App.app/Contents/MacOS/My App" }]);
});

test("T12 case 1: not running before, one new process after → recorded", async () => {
  const { createLaunchRecords } = await load();
  const records = createLaunchRecords({ readPs: fakePs([[row(1, "/sbin/launchd")], [row(1, "/sbin/launchd"), row(77, EXE)]]), wait: noWait });
  const out = await records.launch("calc", APP, started());
  assert.deepEqual(out.record, { id: "calc", pid: 77, start: "Wed Dec 17 09:12:03 2026" });
  assert.equal(out.ok, true);
});

test("T12 case 2: already running → started anyway but a handoff, never recorded", async () => {
  const { createLaunchRecords } = await load();
  const records = createLaunchRecords({ readPs: fakePs([[row(55, EXE)]]), wait: noWait });
  const start = started();
  const out = await records.launch("calc", APP, start);
  assert.equal(out.handoff, "already_running");
  assert.equal(start.count(), 1);
  assert.equal(records.size(), 0);
});

test("T12 case 3: the owner quit and relaunched → the record dies with the old start time", async () => {
  const { createLaunchRecords } = await load();
  const relaunched = [row(77, EXE, "Wed Dec 17 10:00:00 2026")];
  const records = createLaunchRecords({ readPs: fakePs([[], [row(77, EXE)], relaunched]), wait: noWait });
  await records.launch("calc", APP, started());
  assert.equal(await records.live("calc"), null);
  assert.equal(records.size(), 0);
});

test("a live record is answered while its pid keeps the same start time", async () => {
  const { createLaunchRecords } = await load();
  const records = createLaunchRecords({ readPs: fakePs([[], [row(77, EXE)]]), wait: noWait });
  await records.launch("calc", APP, started());
  assert.equal((await records.live("calc")).pid, 77);
});

test("two new processes in the bundle → handoff, not a guess", async () => {
  const { createLaunchRecords } = await load();
  const records = createLaunchRecords({ readPs: fakePs([[], [row(77, EXE), row(78, `${APP}/Contents/MacOS/Helper`)]]), wait: noWait });
  assert.equal((await records.launch("calc", APP, started())).handoff, "many_processes");
});

test("a slow start is found on a later read; none at all is a handoff", async () => {
  const { createLaunchRecords } = await load();
  const waits = [];
  const wait = async (ms) => { waits.push(ms); };
  const slow = createLaunchRecords({ readPs: fakePs([[], [], [row(77, EXE)]]), wait });
  assert.equal((await slow.launch("calc", APP, started())).record.pid, 77);
  assert.deepEqual(waits, [150]);
  const never = createLaunchRecords({ readPs: fakePs([[]]), wait: noWait });
  assert.equal((await never.launch("calc", APP, started())).handoff, "no_new_process");
});

test("a failed launch is answered as is; a failed ps read is a handoff", async () => {
  const { createLaunchRecords } = await load();
  const records = createLaunchRecords({ readPs: fakePs([[]]), wait: noWait });
  assert.deepEqual(await records.launch("calc", APP, async () => ({ ok: false, reason: "launch_failed" })), { ok: false, reason: "launch_failed" });
  const blind = createLaunchRecords({ readPs: async () => null, wait: noWait });
  const out = await blind.launch("calc", APP, started());
  assert.equal(out.handoff, "ps_failed");
  assert.equal(out.ok, true);
});

test("a process with the same name outside the bundle folder does not count", async () => {
  const { createLaunchRecords } = await load();
  const records = createLaunchRecords({ readPs: fakePs([[row(9, "/Applications/Calc.app.bak/Contents/MacOS/Calc")], [row(9, "/Applications/Calc.app.bak/Contents/MacOS/Calc"), row(77, EXE)]]), wait: noWait });
  assert.equal((await records.launch("calc", APP, started())).record.pid, 77);
});
