"use strict";

// The macOS docking helper (ruling S10) checked on Linux: its source is grepped for the bridge and
// surface rules (MD17, MD25, MD26) and its command loop runs in a VM against a fake JXA bridge
// (MD9, MD25 fuzz, MD27, EOF exit). Whether the real bridge behaves is the Mac pass (test/macdock).

const { describe, it, before } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const FILE = path.join(__dirname, "..", "native", "macDockHelper.js");
const source = fs.readFileSync(FILE, "utf8");
const code = source.split("\n").filter((l) => !l.trimStart().startsWith("//")).join("\n");

// A fake of the slice of JXA the helper touches: `$` is callable and carries the C functions. The
// script ends in run(), so loading it consumes `input` exactly as osascript would.
function fakeJxa({ input = [], windows = [], polls = [], axWindowsError = 0, axPositionError = 0, clock = { s: 0 } } = {}) {
  const out = [];
  const calls = [];
  // JXA hands an NSData length back as a string, not a number (measured on the Mac: typeof
  // d.length is "string", d.length === 0 is false at EOF). A shim with a number hid an EOF spin.
  const data = (text) => ({ length: String(text.length), text });
  let emptyReads = 0;
  const nextInput = () => {
    if (input.length) return input.shift();
    emptyReads += 1;
    if (emptyReads > 50) throw new Error("the helper kept reading after stdin EOF");
    return "";
  };
  const $ = (v) => ({ js: v, dataUsingEncoding: () => v });
  const ZERO16 = { js: "AAAAAAAAAAAAAAAAAAAAAA==" };
  const AX = { AXWindows: { count: 1, objectAtIndex: () => ({ win: 0 }) }, AXSubrole: { js: "AXStandardWindow" }, AXPosition: {}, AXSize: {} };
  Object.assign($, {
    NSMutableData: {
      // A 16-byte buffer is an AX point or size; it is decoded so a test can read where a set put the window.
      alloc: { initWithBase64EncodedStringOptions: (b64) => {
        const bytes = Buffer.from(b64.js, "base64");
        return { bytes: { pair: bytes.length === 16 ? [bytes.readDoubleLE(0), bytes.readDoubleLE(8)] : null }, mutableBytes: {} };
      } },
      dataWithLength: () => ({ mutableBytes: {}, base64EncodedStringWithOptions: () => ZERO16 }),
    },
    NSString: { alloc: { initWithDataEncoding: (d) => ({ js: d.text }) } },
    NSFileHandle: {
      fileHandleWithStandardInput: { get availableData() { return data(nextInput()); } },
      fileHandleWithStandardOutput: { writeData: (line) => out.push(JSON.parse(line)) },
    },
    CGWindowListCopyWindowInfo: (options, rel) => { calls.push(["list", options, rel]); return windows; },
    CFAbsoluteTimeGetCurrent: () => clock.s,
    NSRunningApplication: { runningApplicationWithProcessIdentifier: (pid) => { calls.push(["app", pid]); return { isNil: () => false, hide: true, unhide: true, hidden: false }; } },
    AXIsProcessTrusted: () => { calls.push(["trust"]); return true; },
    AXIsProcessTrustedWithOptions: () => { calls.push(["trust-prompt"]); return false; },
    AXUIElementCreateSystemWide: () => ({ systemWide: true }),
    AXUIElementSetMessagingTimeout: (el, seconds) => { calls.push(["ax-timeout", el, seconds]); return 0; },
    AXUIElementCreateApplication: (pid) => { calls.push(["ax-app", pid]); return { pid }; },
    AXUIElementCopyAttributeValue: (el, attr, r) => { if (attr.js === "AXWindows" && axWindowsError) return axWindowsError; if (attr.js === "AXPosition" && axPositionError) return axPositionError; r[0] = AX[attr.js]; return r[0] ? 0 : -25205; },
    AXUIElementSetAttributeValue: (el, attr, value) => { calls.push(["ax-set", attr.js, value.pair]); return 0; },
    AXValueCreate: (type, bytes) => ({ pair: bytes.pair }),
    AXValueGetValue: () => true,
    poll: (fds, count, ms) => {
      calls.push(["poll", ms]);
      const next = polls.length ? polls.shift() : 1;
      return typeof next === "function" ? next() : next;
    },
  });
  const ObjC = { import() {}, bindFunction: () => {}, deepUnwrap: (x) => x, castRefToObject: (x) => x };
  const context = vm.createContext({ ObjC, $, Ref: () => [], Uint8Array, Float64Array, Object, Number, String, JSON, Array, Math, Error });
  vm.runInContext(`${source}\nthis.handle = handle; this.COMMANDS = COMMANDS; this.followTick = followTick; this.following = () => follow;`, context, { filename: FILE });
  return { context, out, calls, ask: (line) => JSON.parse(context.handle(line)) };
}

const HOST = { kCGWindowNumber: 9, kCGWindowLayer: 0, kCGWindowOwnerPID: 1, kCGWindowBounds: { X: 100, Y: 50, Width: 800, Height: 600 } };

describe("macDockHelper.js source (MD17, MD25, MD26)", () => {
  it("MD25 every AXValue call goes through bindFunction over NSData bytes, never Ref()", () => {
    const binds = code.indexOf('ObjC.bindFunction("AXValueCreate", ["id", ["unsigned int", "void *"]])');
    assert.ok(binds >= 0 && code.includes('ObjC.bindFunction("AXValueGetValue", ["bool", ["id", "unsigned int", "void *"]])'));
    const uses = [...code.matchAll(/\$\.AXValue(Create|GetValue)\(([^)]*)\)/g)];
    assert.equal(uses.length, 2, "one wrapper each");
    for (const [call, , args] of uses) {
      assert.ok(code.indexOf(call) > binds, `${call} after its bindFunction`);
      assert.match(args, /\.(bytes|mutableBytes)$/u, `${call} passes NSData bytes`);
      assert.doesNotMatch(args, /Ref\(/u, call);
    }
    assert.doesNotMatch(code, /AXValueCreate\([^)]*Ref\(|AXValueGetValue\([^)]*Ref\(/u);
  });

  it("every AX call gives up before main's answer deadline, set once before the first request", async () => {
    const { ANSWER_MS } = await import("../native/macDockClient.mjs");
    const { calls } = fakeJxa({ input: ["1 trust\n"] });
    assert.deepEqual(calls[0], ["ax-timeout", { systemWide: true }, 0.25]);
    assert.equal(calls.filter(([kind]) => kind === "ax-timeout").length, 1);
    assert.ok(0.25 * 1000 * 2 < ANSWER_MS, "two timed-out calls still answer inside the deadline");
  });

  it("MD17 no event, key, AX action, value set, focus or activation is reachable", () => {
    for (const forbidden of [/AXPress/u, /AXRaise/u, /AXUIElementPerformAction/u, /AXValue"\)/u, /AXFocused/u, /AXMain"/u, /activate/iu, /CGEventPost|CGEventCreate/u, /PostEvent/u, /makeKey/u, /AXFrontmost/u]) {
      assert.doesNotMatch(code, forbidden, String(forbidden));
    }
    const sets = [...code.matchAll(/AXUIElementSetAttributeValue\([^,]+,\s*\$\("([^"]+)"\)/g)].map((m) => m[1]);
    assert.deepEqual([...new Set(sets)].sort(), ["AXPosition", "AXSize"]);
  });

  it("MD26 the helper never reads the frontmost app", () => {
    assert.doesNotMatch(code, /frontmost|AXFocusedApplication|menuBarOwning/iu);
  });

  it("MD17 the helper's command table is exactly the protocol's", async () => {
    const { COMMANDS } = await import("../native/macDockProtocol.mjs");
    assert.deepEqual(Object.keys(fakeJxa().context.COMMANDS).sort(), Object.keys(COMMANDS).sort());
  });

  it("parses as plain JavaScript (osascript -l JavaScript is JavaScriptCore)", () => {
    assert.doesNotThrow(() => new vm.Script(source, { filename: FILE }));
  });
});

describe("macDockHelper.js command loop on a fake bridge", () => {
  let rig;
  before(() => {
    rig = fakeJxa();
    for (const line of ["1 allow 42", "2 windows 42", "3 bind 42 0"]) assert.equal(rig.ask(line).err, undefined, line);
  });

  it("MD9 refuses every pid main did not allow, before any AX or app call", () => {
    const { ask, calls } = fakeJxa();
    for (const cmd of ["7 windows 42", "8 bind 42 0", "9 frame 42", "10 set 42 0 0 10 10", "11 hide 42", "12 unhide 42", "13 hidden 42", "14 follow 99 42 0 0 0 0", "15 drop 42"]) {
      assert.equal(ask(cmd).err, "pid_not_allowed", cmd);
    }
    // The startup timeout is set on the system-wide element, never on a program.
    assert.deepEqual(calls.filter(([kind]) => kind !== "ax-timeout"), []);
  });

  it("MD25 fuzz: bad numbers, unknown commands and garbage answer an error and never throw", () => {
    const { ask } = rig;
    const lines = ["2 set 42 NaN 0 10 10", "3 set 42 1e300 0 10 10", "4 set 42 0 0 -5 10", "5 order -1 3", "6 order 1.5 3", "7 allow 0", "8 allow 99999999999",
      "9 nope", "10", "", "x y z", "11 set 42", "12 bind 42 5000", "13 follow 1 42 0 Infinity", "13 follow 1 42 0 0 0 NaN", "14 __proto__", "15 constructor 1", "16 toString"];
    for (const line of lines) {
      const res = ask(line);
      assert.equal(typeof res.err, "string", `${line} → ${JSON.stringify(res)}`);
    }
  });

  it("answers with the request's id", () => {
    assert.deepEqual(rig.ask("41 ping"), { ok: true, id: 41 });
  });

  it("MD1 trust prompts only when asked to", () => {
    const { ask, calls } = fakeJxa();
    ask("1 trust check");
    ask("2 trust prompt");
    assert.deepEqual(calls.filter(([k]) => k.startsWith("trust")), [["trust"], ["trust-prompt"]]);
  });

  it("MD5/MD6 order names B below the program in layer 0 without the host, and D only from a layer below 0", () => {
    const w = (n, layer, pid = 1) => ({ kCGWindowNumber: n, kCGWindowLayer: layer, kCGWindowOwnerPID: pid, kCGWindowBounds: { X: 0, Y: 0, Width: 1, Height: 1 } });
    const { ask } = fakeJxa({ windows: [w(90, 25), w(3, 0), w(5, 0), w(9, 0), w(7, 0), w(80, -2147483603), w(81, -2147483624)] });
    assert.deepEqual(ask("1 order 5 9"), { prog: true, host: true, hostAbove: false, below: 7, desktop: 80, id: 1 });
    assert.deepEqual(ask("2 order 9 3"), { prog: true, host: true, hostAbove: true, below: 7, desktop: 80, id: 2 });
    assert.deepEqual(ask("3 order 7 3"), { prog: true, host: true, hostAbove: true, below: 0, desktop: 80, id: 3 });
    assert.equal(ask("4 order 90 3").prog, false, "a layer-25 window is never the program or B");
  });

  it("MD25 exits on stdin EOF after answering what it read, split lines included", () => {
    const { out } = fakeJxa({ input: ["1 ping\n2 pi", "ng\n"] });
    assert.deepEqual(out.map((r) => r.id), [1, 2]);
  });

  it("MD27 a follow ticks while idle and still answers the next request", () => {
    const { out, calls } = fakeJxa({ windows: [HOST], polls: [0, 0, 1], input: ["1 allow 42\n2 windows 42\n3 bind 42 0\n4 follow 9 42 20 30 -40 -60 0\n", "5 hide 42\n"] });
    assert.deepEqual(out.map((r) => [r.id, r.err ?? "ok"]), [[1, "ok"], [2, "ok"], [3, "ok"], [4, "ok"], [5, "ok"]]);
    assert.equal(calls.filter(([k]) => k === "poll").length >= 3, true, "stdin polled between ticks");
    assert.deepEqual(calls.filter(([k]) => k === "ax-set").map(([, a]) => a), ["AXPosition", "AXSize"], "placed and sized once; a still host costs nothing more");
  });

  it("MD4 a follow sizes the program only when the host's size changes", () => {
    const host = structuredClone(HOST);
    const move = () => { host.kCGWindowBounds.X += 5; return 0; };
    const grow = () => { host.kCGWindowBounds.Width += 30; return 0; };
    const { calls } = fakeJxa({ windows: [host], polls: [0, move, grow, 1], input: ["1 allow 42\n2 windows 42\n3 bind 42 0\n4 follow 9 42 20 30 -40 -60 0\n"] });
    assert.deepEqual(calls.filter(([k]) => k === "ax-set").map(([, a]) => a), ["AXPosition", "AXSize", "AXPosition", "AXPosition", "AXSize"]);
  });

  it("MD8 reports the one layer-0 entry of the pid with the window's exact bounds", () => {
    const at = (n, pid, x) => ({ kCGWindowNumber: n, kCGWindowLayer: 0, kCGWindowOwnerPID: pid, kCGWindowBounds: { X: x, Y: 0, Width: 0, Height: 0 } });
    const one = fakeJxa({ windows: [at(11, 42, 0), at(12, 42, 5), at(13, 7, 0)] });
    one.ask("1 allow 42");
    assert.deepEqual(one.ask("2 windows 42").wins.map((w) => [w.n, w.why, w.std]), [[11, "ok", true]]);
    const two = fakeJxa({ windows: [at(11, 42, 0), at(12, 42, 0)] });
    two.ask("1 allow 42");
    assert.deepEqual(two.ask("2 windows 42").wins.map((w) => [w.n, w.why]), [[0, "ambiguous"]]);
  });

  it("MDR4 a bound window whose frame cannot be read answers the AX code, so main can tell destroyed (-25202) from busy", () => {
    const at = { kCGWindowNumber: 11, kCGWindowLayer: 0, kCGWindowOwnerPID: 42, kCGWindowBounds: { X: 0, Y: 0, Width: 0, Height: 0 } };
    const { ask } = fakeJxa({ windows: [at], axPositionError: -25202 });
    ask("1 allow 42");
    ask("2 windows 42");
    ask("3 bind 42 0");
    assert.deepEqual(ask("4 frame 42"), { id: 4, frame: null, code: -25202 });
  });

  it("MD8 names why the window list could not be read: still starting, not trusted, or another error", () => {
    // Measured on macOS 27.2.1 (2026-12-18): a cold-launched Calculator answers -25204 until ~346 ms.
    for (const [code, err] of [[-25204, "not_ready"], [-25212, "not_ready"], [-25211, "not_trusted"], [-25200, "no_ax"]]) {
      const { ask } = fakeJxa({ axWindowsError: code });
      ask("1 allow 42");
      assert.deepEqual(ask("2 windows 42"), { id: 2, err, code }, String(code));
    }
  });
});

// LB16 (ruling S10 re-rule, option 3a): the follow may lead the host by its own speed. Each tick is
// driven by hand: the clock and the host move, then followTick runs, as the 4 ms poll would run it.
// The host steps every ~25 ms, as a real drag measured on the Mac (MD-RESULTS, 23–33 ms).
function followRig(flag) {
  const host = structuredClone(HOST);
  const clock = { s: 0 };
  const rig = fakeJxa({ windows: [host], clock });
  for (const line of ["1 allow 42", "2 windows 42", "3 bind 42 0", `4 follow 9 42 20 30 -40 -60 ${flag}`]) assert.equal(rig.ask(line).err, undefined, line);
  const tick = (ms, x, y = host.kCGWindowBounds.Y) => {
    clock.s = ms / 1000;
    host.kCGWindowBounds.X = x;
    host.kCGWindowBounds.Y = y;
    rig.context.followTick();
  };
  const positions = () => rig.calls.filter(([kind, attr]) => kind === "ax-set" && attr === "AXPosition").map(([, , pair]) => pair);
  return { ...rig, clock, tick, positions, following: () => rig.context.following() };
}

const DRAG = [[0, 100], [25, 125], [27, 130], [50, 150], [75, 200], [100, 180], [140, 180], [300, 180]];

describe("macDockHelper.js LB16 follow extrapolation", () => {
  it("toggle off places the program exactly at host + offset on every change, as before LB16", () => {
    const rig = followRig(0);
    for (const [ms, x] of DRAG) rig.tick(ms, x);
    assert.deepEqual(rig.positions(), [[120, 80], [145, 80], [150, 80], [170, 80], [220, 80], [200, 80]]);
    assert.equal(rig.following(), null, "ends 100 ms after the last change");
  });

  it("toggle on leads by the speed of the last two samples at least 4 ms apart, capped, and drops the lead on a turn", () => {
    const rig = followRig(1);
    for (const [ms, x] of DRAG) rig.tick(ms, x);
    // 0: first tick, no lead. 25: 1000 px/s → 12. 27: 2 ms after the sample, the lead is held.
    // 50: speed from the 25 ms sample, not the 27 ms one. 75: 2000 px/s → 24, capped at 16. 100: a turn.
    assert.deepEqual(rig.positions(), [[120, 80], [157, 80], [162, 80], [182, 80], [236, 80], [200, 80]]);
    assert.equal(rig.following(), null);
  });

  it("the 4 ms rule: a sample 3 ms after the last one carries no speed, one 4 ms after does", () => {
    const three = followRig(1);
    three.tick(0, 100);
    three.tick(3, 103);
    assert.deepEqual(three.positions().at(-1), [123, 80]);
    const four = followRig(1);
    four.tick(0, 100);
    four.tick(4, 104);
    assert.deepEqual(four.positions().at(-1), [136, 80]);
  });

  it("a change seen under 4 ms after the sample is placed with the held lead and leaves the sample alone", () => {
    const rig = followRig(1);
    for (const [ms, x] of [[0, 100], [25, 125], [27, 135], [50, 150]]) rig.tick(ms, x);
    // Had 27 ms become the sample, 50 ms would lead by 15 px / 23 ms → 8 and land on 178.
    assert.deepEqual(rig.positions(), [[120, 80], [157, 80], [167, 80], [182, 80]]);
  });

  it("caps the lead at 16 px on each axis, either way", () => {
    const rig = followRig(1);
    rig.tick(0, 100, 50);
    rig.tick(25, 200, 0);
    assert.deepEqual(rig.positions().at(-1), [236, 14]);
  });

  it("the first tick of a follow has one sample and places exactly, even mid-drag", () => {
    const rig = followRig(1);
    rig.tick(0, 400, 300);
    assert.deepEqual(rig.positions(), [[420, 330]]);
  });

  it("a turn drops the lead on that axis only, and the next step in the new direction leads again", () => {
    const rig = followRig(1);
    for (const [ms, x, y] of [[0, 100, 50], [25, 125, 75], [50, 100, 100], [75, 75, 125]]) rig.tick(ms, x, y);
    assert.deepEqual(rig.positions(), [[120, 80], [157, 117], [120, 142], [83, 167]]);
  });

  it("a stop puts the program back on the exact offset one host step later, and the follow ends after that", () => {
    const rig = followRig(1);
    for (const [ms, x] of [[0, 100], [25, 125], [50, 150], [60, 150]]) rig.tick(ms, x);
    assert.deepEqual(rig.positions().at(-1), [182, 80], "10 ms still is not yet a stop");
    rig.tick(76, 150);
    assert.deepEqual(rig.positions().at(-1), [170, 80], "a step interval still is a stop");
    rig.tick(170, 150);
    assert.notEqual(rig.following(), null);
    rig.tick(180, 150);
    assert.equal(rig.following(), null);
    assert.equal(rig.positions().length, 4);
  });

  it("never ends a follow with the lead still applied, however late the tick", () => {
    const rig = followRig(1);
    rig.tick(0, 100);
    rig.tick(25, 125);
    rig.tick(200, 125);
    assert.deepEqual(rig.positions(), [[120, 80], [157, 80], [145, 80]]);
    assert.notEqual(rig.following(), null);
    rig.tick(301, 125);
    assert.equal(rig.following(), null);
  });

  it("a follow re-sent mid-drag for the same program keeps its sample; the toggle in it applies at once", () => {
    const rig = followRig(1);
    rig.tick(0, 100);
    rig.tick(25, 125);
    assert.equal(rig.ask("5 follow 9 42 20 30 -40 -60 1").err, undefined);
    rig.tick(50, 150);
    assert.deepEqual(rig.positions().at(-1), [182, 80]);
    assert.equal(rig.ask("6 follow 9 42 20 30 -40 -60 0").err, undefined);
    rig.tick(52, 150);
    assert.deepEqual(rig.positions().at(-1), [170, 80], "off again: back on the exact offset");
  });

  it("a clock that steps back drops the sample instead of dividing by a negative time", () => {
    const rig = followRig(1);
    rig.tick(10000, 100);
    rig.tick(10025, 125);
    rig.tick(5000, 150);
    assert.deepEqual(rig.positions(), [[120, 80], [157, 80], [170, 80]]);
  });

  it("MD19 the toggle adds no poll, no timer and no window read: the run loop makes the same calls", () => {
    const run = (flag) => {
      const host = structuredClone(HOST);
      const clock = { s: 0 };
      const step = () => { clock.s += 0.01; host.kCGWindowBounds.X += 10; return 0; };
      const { calls } = fakeJxa({ windows: [host], clock, polls: [step, step, step, step, step, 0, 0, 1], input: [`1 allow 42\n2 windows 42\n3 bind 42 0\n4 follow 9 42 20 30 -40 -60 ${flag}\n`] });
      return calls;
    };
    const off = run(0);
    const on = run(1);
    const other = (calls) => calls.filter(([kind]) => kind !== "ax-set");
    assert.deepEqual(other(on), other(off));
    assert.deepEqual(on.filter(([k]) => k === "poll").map(([, ms]) => ms), [4, 4, 4, 4, 4, 4, 4, 4]);
    assert.notDeepEqual(on.filter(([k]) => k === "ax-set"), off.filter(([k]) => k === "ax-set"), "the toggle reached the follow");
  });

  it("MD25 fuzz: the toggle is 0 or 1; anything else, or none, answers bad_number and keeps the old follow", () => {
    const rig = followRig(0);
    for (const flag of ["2", "-1", "yes", "NaN", "Infinity", "0.5", "1.5", "true", ""]) {
      assert.equal(rig.ask(`5 follow 9 42 20 30 -40 -60 ${flag}`.trimEnd()).err, "bad_number", JSON.stringify(flag));
      assert.equal(rig.following().extrapolate, false, JSON.stringify(flag));
    }
    assert.equal(rig.ask("6 follow 9 42 20 30 -40 -60 1").err, undefined);
    assert.equal(rig.following().extrapolate, true);
  });
});
