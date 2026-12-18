"use strict";

// PP15: program panes measured under real window managers (test/realwm/run.sh: a private Xvfb,
// the WM with compositing off, its own session bus and a throwaway HOME). The fake-WM suites
// cannot show focus, stacking or the WM's own rules; this can.
// Caveat: skipped, with the missing piece named, on any machine without Linux, Xvfb, the WM
// binary, the X tools or an installed Electron, so CI runners without them prove nothing here.
// The full N=20/50 measurement is run.sh itself; this runs a few cases 3 times each.

const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const { spawnSync } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const RIG = path.join(__dirname, "realwm", "run.sh");
const TOOLS = ["bash", "Xvfb", "dbus-run-session", "xdotool", "wmctrl", "xwininfo", "xprop", "xdpyinfo"];
const RUNS = 3;

const onPath = (bin) => (process.env.PATH || "").split(path.delimiter).some((dir) => {
  try {
    fs.accessSync(path.join(dir, bin), fs.constants.X_OK);
    return true;
  } catch {
    return false;
  }
});

function whyNot(wmBins) {
  if (process.platform !== "linux") return "program panes are X11-only: not Linux";
  const gone = [...wmBins, ...TOOLS].filter((bin) => !onPath(bin));
  if (gone.length > 0) return `not installed: ${gone.join(", ")}`;
  try {
    require("electron");
  } catch {
    return "Electron is not installed";
  }
  return false;
}

function runRig(t, wm, cases) {
  const results = fs.mkdtempSync(path.join(os.tmpdir(), "realwm-"));
  t.after(() => fs.rmSync(results, { recursive: true, force: true }));
  const run = spawnSync("bash", [RIG, wm, cases.join(" "), String(RUNS)], {
    env: { ...process.env, REALWM_RESULTS: results },
    encoding: "utf8",
    timeout: 300_000,
  });
  const read = (name) => fs.readFileSync(path.join(results, wm, `${name}.txt`), "utf8");
  // PP16: a green record counts only for the commit it names.
  const head = spawnSync("git", ["rev-parse", "HEAD"], { cwd: __dirname, encoding: "utf8" }).stdout.trim();
  assert.match(read("wm"), new RegExp(`^commit=${head} dirty=[01]$`, "m"), "wm.txt names the measured commit");
  return { run, read };
}

function assertGreen({ run, read }, cases) {
  for (const name of cases) {
    const lines = read(name).split("\n").filter((line) => / (PASS|FAIL)( |$)/.test(line));
    assert.ok(lines.length > 0, `${name}: no verdicts\n${run.stderr.slice(-2000)}`);
    assert.deepEqual(lines.filter((line) => line.includes(" FAIL")), [], `${name} has failures`);
  }
  assert.equal(run.status, 0, `run.sh exited ${run.status} (signal ${run.signal})`);
}

// qdbus drives KWin's window switcher in pp7e (test/realwm/lib.sh switch_window). xfwm4 has no
// pp7e: its switcher never moves under XTEST on Xvfb, plain windows included.
const MEASURED = {
  kwin: { bins: ["kwin_x11", "qdbus"], cases: ["pp7a", "pp7b", "pp7c", "pp7d", "pp7e", "pp9-dialog", "pp2-killA", "pp12", "pp14", "lp2a"] },
  xfwm4: { bins: ["xfwm4"], cases: ["pp7a", "pp7b", "pp7c", "pp7d", "pp9-dialog", "pp2-killA", "pp12", "pp14", "lp2a"] },
};

// T-LP9 closes a held konsole running vim; a desktop without konsole or vim skips that case alone.
const TERMINAL_CASES = ["lp9"];

for (const [wm, { bins, cases }] of Object.entries(MEASURED)) {
  describe(`program panes under ${wm} (PP15)`, () => {
    it(`${cases.join(", ")} pass ${RUNS} times each`, { skip: whyNot(bins), timeout: 360_000 }, (t) => {
      assertGreen(runRig(t, wm, cases), cases);
    });
    it(`${TERMINAL_CASES.join(", ")} pass ${RUNS} times each`, { skip: whyNot([...bins, "konsole", "vim"]), timeout: 360_000 }, (t) => {
      assertGreen(runRig(t, wm, TERMINAL_CASES), TERMINAL_CASES);
    });
  });
}
