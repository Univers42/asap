// R260 on a Mac test copy (asap #260): a file locked in Finder (uchg) opens read-only, offers Make writable…,
// and after Unlock in main's box takes typing and saves. Run on the Mac against a copy whose root `dir` is
// granted with edits on: node finder-lock-row.mjs <port> <absolute dir> <copy's main pid>
// Main asks only in a focused window, so the copy is brought to the front for the box and hidden after.
// Caveat: the box is answered through System Events by pid; without Accessibility, or a box slower than
// 10 s, the row reads "no box" although the app may be right.
import { execFileSync } from "node:child_process";
import { chmodSync, readFileSync, writeFileSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import { connect, evaluate, showThisComputer, until, verdicts } from "./disk-cdp.mjs";
import { armAndType, openFile, waitFor } from "./disk-perms-smoke.mjs";

const [port, dir, pid, ...extra] = process.argv.slice(2);
if (!port || !dir || !isAbsolute(dir) || !/^\d+$/.test(pid ?? "") || extra.length || process.platform !== "darwin") {
  console.error("usage (macOS): node finder-lock-row.mjs <port> <absolute dir> <app pid>");
  process.exit(2);
}
const app = connect(port);
const verdict = verdicts();
const NAME = "finder-locked.txt";
const file = join(dir, NAME);
const flags = () => execFileSync("/usr/bin/stat", ["-f", "%Xf", file], { encoding: "utf8" }).trim();
const BUTTON = `[...document.querySelectorAll("button")].find((b) => b.textContent.trim() === "Make writable…")`;
const systemEvents = (lines) => execFileSync("/usr/bin/osascript", ["-e", `tell application "System Events"\nset p to first application process whose unix id is ${pid}\n${lines}\nend tell`], { encoding: "utf8" });
const UNLOCK = 'if exists sheet 1 of window 1 of p then\nclick button "Unlock" of sheet 1 of window 1 of p\nelse\nclick button "Unlock" of window 1 of p\nend if';

try { execFileSync("/usr/bin/chflags", ["nouchg", file]); } catch { /* not there yet */ }
writeFileSync(file, "locked\n");
chmodSync(file, 0o644);
execFileSync("/usr/bin/chflags", ["uchg", file]);

const page = await app.appPage();
await showThisComputer(page);
const tree = await until(async () => {
  for (const frame of await app.filesFrames()) {
    if ((await evaluate(frame, "document.body.innerText").catch(() => "")).includes(NAME)) return frame;
  }
  return null;
});
const pane = tree ? await openFile(tree, NAME, app) : null;
const offered = Boolean(pane && await until(() => evaluate(pane, `Boolean(${BUTTON})`)));
verdict.say("R260 offers-make-writable", offered, `flags ${flags()}${pane ? "" : ", no tab"}`);
if (offered) {
  // A copy started with `open -g` takes focus a moment after frontmost; a click before that is refused
  // (main asks only in a focused window), which read as "box not seen" on 0.6.88 (2026-12-16).
  systemEvents("set frontmost of p to true");
  const front = await waitFor(() => evaluate(page, "document.hasFocus()"), Boolean, 4000);
  await evaluate(pane, `${BUTTON}.click()`);
  const answered = await waitFor(async () => { try { systemEvents(UNLOCK); return true; } catch { return false; } }, Boolean, 10_000);
  const unlocked = await waitFor(async () => flags() === "0", Boolean, 6000);
  systemEvents("set visible of p to false");
  const typed = unlocked && await armAndType(page, pane, "u");
  const saved = typed && await waitFor(async () => readFileSync(file, "utf8").includes("u"), Boolean, 5000);
  verdict.say("R260 unlock-then-save", Boolean(answered && unlocked && saved), `front ${Boolean(front)}, box ${answered ? "answered" : "not seen"}, flags ${flags()}, bytes ${JSON.stringify(readFileSync(file, "utf8"))}`);
}
try { execFileSync("/usr/bin/chflags", ["nouchg", file]); } catch { /* already unlocked */ }
verdict.end();
