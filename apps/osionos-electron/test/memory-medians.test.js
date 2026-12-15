"use strict";
// The files smoke's paired memory judge (groot workbench ruling, Amendment 3 WB69–WB72): unit and
// develop runs from one window, judged on their medians. Lines are copied from the 2026-12-15 wb60p batch.
const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const { pathToFileURL } = require("node:url");

const load = () => import(pathToFileURL(path.join(__dirname, "smoke", "memory-medians.mjs")));
const WB60P = [
  "unit-1 rc=0 wb60-memory-measures — B0=771.1 B1=868.5 B10=882.9 dTS1=97.4 d10=111.8 X=4.8 live=5 parked=3",
  "dev-1 rc=1 wb60-memory-measures — B0=768.3 B1=748.5 B10=772.5 dTS1=-19.8 d10=4.2 X=null live=5 parked=0",
  "unit-2 rc=1 wb60-memory-measures — B0=763 B1=857.9 B10=930.1 dTS1=94.9 d10=167.1 X=24.1 live=5 parked=3",
  "dev-2 rc=1 wb60-memory-measures — B0=747.9 B1=753.9 B10=771.2 dTS1=6 d10=23.3 X=null live=5 parked=0",
  "unit-3 rc=1 wb60-memory-measures — B0=745.8 B1=868 B10=931.7 dTS1=122.2 d10=185.9 X=21.2 live=5 parked=3",
  "dev-3 rc=1 wb60-memory-measures — B0=750.2 B1=756.5 B10=776.8 dTS1=6.3 d10=26.6 X=null live=5 parked=0",
];
const verdict = (lines, name) => lines.find((l) => l.startsWith(`${name}-`)) ?? `no ${name} line`;

test("a measures line reads its signed numbers; X=null is not a number", async () => {
  const { measuresOf } = await load();
  const dev = measuresOf(WB60P[1]);
  assert.equal(dev.dTS1, -19.8);
  assert.equal(dev.B10, 772.5);
  assert.equal(Number.isNaN(dev.X), true);
  assert.equal(measuresOf("no measures here"), null);
});

test("an even count takes the mean of the middle two", async () => {
  const { median } = await load();
  assert.equal(median([3, 1, 2]), 2);
  assert.equal(median([4, 1, 3, 2]), 2.5);
});

test("three wb60p pairs: WB69 passes at 930.1 <= 950.2, but a 74.1 delta spread needs 5 runs (WB71)", async () => {
  const { judgePaired } = await load();
  const { lines, failed } = judgePaired(WB60P);
  assert.match(verdict(lines, "PASS wb69"), /930\.1 ≤ 750\.2 \+ 200 = 950\.2/);
  assert.match(verdict(lines, "PASS wb70"), /930\.1/);
  assert.match(verdict(lines, "PASS wb72"), /750\.2/);
  assert.match(verdict(lines, "FAIL wb71"), /3 of 5/);
  assert.equal(failed, true);
});

test("develop's tree above 770 stops the batch (WB72), and a run over 1000 is the hard stop (WB70)", async () => {
  const { judgePaired } = await load();
  const heavy = WB60P.map((l) => l.replace(/^(dev-\d.*?)B0=\d+(\.\d+)?/, "$1B0=771").replace("unit-3 rc=1 wb60-memory-measures — B0=745.8 B1=868 B10=931.7", "unit-3 rc=1 wb60-memory-measures — B0=745.8 B1=868 B10=1001"));
  const { lines } = judgePaired(heavy);
  assert.match(verdict(lines, "FAIL wb72"), /771 > 770/);
  assert.match(verdict(lines, "FAIL wb70"), /1001/);
});

test("the table holds one column per run and a median column", async () => {
  const { judgePaired } = await load();
  const { lines } = judgePaired(WB60P);
  const head = lines.find((l) => l.startsWith("| value"));
  assert.equal(head, "| value | unit-1 | unit-2 | unit-3 | dev-1 | dev-2 | dev-3 | unit median (spread) | develop median (spread) |");
  assert.ok(lines.includes("| B10 | 882.9 | 930.1 | 931.7 | 772.5 | 771.2 | 776.8 | 930.1 (48.8) | 772.5 (5.6) |"));
});
