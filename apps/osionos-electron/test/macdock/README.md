# macOS docking measurement pass (ruling S10)

Scripts that judge the S10 budgets on a real Mac. **Mac only, never in CI.** Linux CI tests only
the arithmetic (`measure-kit.mjs`, in `test/mac-dock-measure-kit.test.js`).

Every driver prints one line per budget and appends it to `results/<driver>.log` (MD22). A line
carries N, p50, p95, max and misses, or `count=` for a count check, then PASS, FAIL or SKIP. A
driver exits 0 only when no row fails and at least one row passes. SKIP is never a pass.

## What each budget needs

| MD | Check | N | Threshold | Script |
|----|-------|---|-----------|--------|
| MD3 | helper spawn → first answer | ≥200 | p95 ≤ 300 ms | helper-bench.mjs |
| MD3 | `set` round trip | ≥200 | p95 ≤ 12 ms | helper-bench.mjs |
| MD3 | helper exits after stdin closes | 20 | max ≤ 1000 ms | helper-bench.mjs |
| MD4 | title-bar drags (8 horizontal, 8 vertical, 8 diagonal): trail | 24 | p95 ≤ 24 px, max reported | cases-follow.mjs |
| MD4 | edge resizes: trail | 10 | p95 ≤ 24 px | cases-follow.mjs |
| MD4 | aligned after release | 24 + 10 | p95 ≤ 50 ms | cases-follow.mjs |
| MD4 | helper CPU while moving / idle 5 s | ≥20 / ≥50 samples | p95 ≤ 25 % / max 0 % | cases-follow.mjs |
| MD4 | will-move and "Window move completed without beginning" log | 1 | read by hand | manual (SKIP row) |
| MD5 | covered after (a) host click, (b) program click, (c) Cmd-Tab, (d) Dock icon, (e) second launch | 50 each | p95 ≤ 50 ms, 0 misses, host key where expected | cases-order.mjs |
| MD6 | the same with nothing else on the Space | 20 | p95 ≤ 50 ms, 0 misses | cases-order.mjs |
| MD7 | other windows after 100 order cycles | 100 | 0 changed lines | cases-order.mjs |
| MD8 | docked window = the AX window at the frame | ≥50 | 0 wrong pairings | cases-order.mjs |
| MD12 | tab switch: hide / show aligned | ≥50 | p95 ≤ 30 ms / ≤ 60 ms | cases-order.mjs |
| MD15 | launcher over a program the page docked | 20 | 0 ms shown over | cases-cover.mjs (`--pane-wid`) |
| MD15 | menu, popover, toast, in-page dialog, sign-in field | 1 each | covered stays 0 | manual (SKIP rows) |
| MD16 | keys: (a) secret field, (b) after a program click, (c) after a click back, (d) Cmd-Tab away and back | 50 each | 0 misdirected | cases-cover.mjs |
| MD18 | open panel (program, folder), message box: hidden before the box | 10 each | 0 boxes before the hide; shown again ≤ 1000 ms | cases-cover.mjs |
| MD18 | keychain and admin prompts | 1 | by hand | manual (SKIP row) |
| MD21 | trust survives 2 version bumps | 2 | still trusted | manual, below |
| MD25 | fuzz the helper | ≥10 000 lines | 0 crashes, 0 unanswered | helper-bench.mjs |
| MD25 | main killed with -9 → helper exits | 20 | max ≤ 1000 ms | helper-bench.mjs |
| MD27 | program front, host title bar dragged: covered / trail | ≥20 | p95 ≤ 50 ms / ≤ 24 px | cases-follow.mjs |
| MD27 | tab switch mid-drag: hide | ≥20 | p95 ≤ 30 ms | cases-follow.mjs |

## Before a run

- **Use an isolated copy only.** Never use the installed app. Test copies take the installed app's
  TCC records.
- **Console state.** The console must be unlocked, and the owner idle for at least 120 s before
  the start. `guard.sh` refuses the run otherwise.
  - Runs are unattended. The pointer and keyboard are the driver's until the run ends.
  - The drivers start `caffeinate -d` themselves.
- **Accessibility.** The owner grants the copy Accessibility in System Settings. Until then,
  every dock open answers `not_trusted`.
- **Test program.** TextEdit is the program.
- **MD6** runs on an empty Space. If anything else is on it, MD6 prints SKIP.
- **Node ≥ 22**, for the global `WebSocket`.
- **Build the oracle once:** `swiftc -O oracle.swift -o oracle` (it is git-ignored).

```sh
sh copy.sh start dock1 <test-zip> 9333          # prints "pid <mainPid>"
node helper-bench.mjs --n 200 --fuzz 10000 --copy-name dock1
node cases-order.mjs  --port 9333 --pid <mainPid> --n 50
node cases-follow.mjs --port 9333 --pid <mainPid> --n 20
node cases-cover.mjs  --port 9333 --pid <mainPid> --n 50
sh copy.sh stop dock1
```

`copy.sh` starts the copy through `~/.asap-test/mac-copy-isolated.sh`. It then relaunches the
copy with the same HOME, data dir and port, plus `ASAP_MAC_DOCK=1`. That variable is what
admits docking and turns it on.

## MD21 by hand

1. Grant the copy Accessibility.
2. Install two version bumps of the same bundle id, one after the other.
3. After each bump:
   - Run `node helper-bench.mjs --n 200`.
   - Read the `MD21 trust` row. It must say trusted, with no new prompt.

## Not yet proven

`pointer.js` (JXA CGEvent posting) and `oracle.swift` were written on Linux. They have not run on
a Mac. The first pass proves them:
- A JXA build that posts nothing shows every case as a miss. That over-reports failure; it never
  produces a false pass.
- An oracle that does not compile stops every driver at its first call.
