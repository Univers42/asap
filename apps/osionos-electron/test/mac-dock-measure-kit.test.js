// The Mac measurement pass judges docking budgets with this arithmetic; Linux CI proves it here.
const test = require("node:test");
const assert = require("node:assert/strict");

const kit = import("./macdock/measure-kit.mjs");

const line = (t, covered, prog = [100, 100, 400, 300], host = [0, 0, 800, 600]) =>
  [t, covered ? 1 : 0, ...host, ...prog].join(" ");

test("stats uses nearest-rank quantiles and ignores non-numbers", async () => {
  const { stats } = await kit;
  const s = stats([5, 1, 3, 2, 4, NaN, 10, 9, 8, 7, 6]);
  assert.deepEqual(s, { n: 10, p50: 5, p95: 10, max: 10 });
  assert.equal(stats([]).n, 0);
  assert.ok(Number.isNaN(stats([]).p95));
});

test("parseTrace keeps only well-formed oracle poll lines", async () => {
  const { parseTrace } = await kit;
  const samples = parseTrace(`${line(10, false)}\nnoise\n1 2 3\n${line(12, true)}\n`);
  assert.equal(samples.length, 2);
  assert.deepEqual(samples[1], { t: 12, covered: true, host: { x: 0, y: 0, w: 800, h: 600 }, prog: { x: 100, y: 100, w: 400, h: 300 } });
});

test("coveredRuns clips runs to the trial window and endsCovered reports a miss", async () => {
  const { parseTrace, coveredRuns, endsCovered } = await kit;
  const s = parseTrace([line(0, true), line(5, false), line(10, true), line(14, false), line(20, true)].join("\n"));
  assert.deepEqual(coveredRuns(s, 2, 18), [3, 4]);
  assert.deepEqual(coveredRuns(s, 2, 25), [3, 4, 5]);
  assert.equal(endsCovered(s, 18), false);
  assert.equal(endsCovered(s, 25), true);
});

test("msUntil times hide and aligned show from the trigger", async () => {
  const { parseTrace, msUntil, isHidden, isAt } = await kit;
  const s = parseTrace([line(0, false), line(7, false, [0, 0, 0, 0]), line(30, false, [100, 101, 400, 300])].join("\n"));
  assert.equal(msUntil(s, 2, isHidden), 5);
  assert.equal(msUntil(s, 8, isHidden), 0);
  assert.equal(msUntil(s, 8, isAt({ x: 100, y: 100, w: 400, h: 300 })), 22);
  assert.equal(msUntil(s, 8, isAt({ x: 500, y: 100, w: 400, h: 300 })), null);
});

test("trailPx measures distance from the host offset and skips hidden samples", async () => {
  const { parseTrace, trailPx } = await kit;
  const s = parseTrace([line(0, false, [110, 120, 4, 4], [10, 20, 800, 600]), line(1, false, [0, 0, 0, 0]), line(2, false, [113, 124, 4, 4], [10, 20, 800, 600])].join("\n"));
  assert.deepEqual(trailPx(s, 0, 2, 100, 100), [0, 5]);
});

test("stateDiff lists only changed window lines", async () => {
  const { stateDiff } = await kit;
  assert.deepEqual(stateDiff("1 0 9 0 0 1 1\n2 0 9 0 0 1 1\n", "2 0 9 0 0 1 1\n1 0 9 0 0 1 1\n"), []);
  assert.deepEqual(stateDiff("1 a\n", "1 b\n"), ["-1 a", "+1 b"]);
});

test("seededRandom replays and fuzzLine stays one line with the helper's id slot", async () => {
  const { seededRandom, fuzzLine } = await kit;
  const a = seededRandom(42);
  const b = seededRandom(42);
  const known = { pids: [501], windows: [77] };
  const one = Array.from({ length: 200 }, (_, i) => fuzzLine(a, i, known));
  assert.deepEqual(one, Array.from({ length: 200 }, (_, i) => fuzzLine(b, i, known)));
  assert.ok(one.every((l) => !l.includes("\n")));
  assert.ok(one.some((l) => l.includes("501")) && one.some((l) => /NaN|Infinity|1e309/.test(l)));
});

test("fuzzLine never allows a pid outside known nor asks for the trust prompt", async () => {
  const { seededRandom, fuzzLine } = await kit;
  const random = seededRandom(7);
  const known = { pids: [501], windows: [77] };
  const lines = Array.from({ length: 5000 }, (_, i) => fuzzLine(random, i, known).split(" "));
  const allows = lines.filter((parts) => parts[1] === "allow");
  assert.ok(allows.length > 0);
  assert.ok(allows.every((parts) => parts.length === 3 && parts[2] === "501"));
  assert.ok(lines.every((parts) => !(parts[1] === "trust" && parts.includes("prompt"))));
});

test("verdictRow fails on too few samples, a p95 over budget or misses", async () => {
  const { verdictRow, countRow, skipRow } = await kit;
  const values = Array.from({ length: 50 }, (_, i) => i);
  assert.equal(verdictRow("MD12", "hide", values, { p95Max: 60, minN: 50 }).ok, true);
  assert.match(verdictRow("MD12", "hide", values, { p95Max: 30, minN: 50 }).line, /FAIL p95>30/);
  assert.match(verdictRow("MD12", "hide", values.slice(1), { p95Max: 60, minN: 50 }).line, /FAIL n<50/);
  assert.match(verdictRow("MD5", "x", values, { minN: 50 }, 1).line, /FAIL misses>0/);
  assert.match(verdictRow("MD5", "x", [], { p95Max: 50, minN: 0 }).line, /FAIL p95>50/);
  assert.equal(countRow("MD7", "order", 100, 100, 0).ok, true);
  assert.match(countRow("MD8", "pairing", 50, 50, 1).line, /FAIL count>0/);
  const skip = skipRow("MD15", "toast", "no opener");
  assert.equal(skip.ok, false);
  assert.match(skip.line, /SKIP/);
});
