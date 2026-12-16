# 0109. The files-edition workbench runs git with a closed config list, opens terminals by ticket, and types tasks only from a hashed listing

- Status: accepted
- Date: 2026-12-14
- Deciders: devil (ruling); the desktop and renderer builders of ASAP Local live with it

## Context

- The design is WORKBENCH-DESIGN.md (406 lines). It has five units:
  - U1 menus (`:60-150`);
  - U2 Problems (`:152-196`);
  - U3 git (`:197-297`);
  - U4 tasks (`:298-349`);
  - U5 Output dropped, plus Issues hidden (`:350-366`).
- The ruling is /mnt/storage/dlesieur/research/rulings/workbench.md (conditions WB1–WB45).
- A poison-repo canary was run on git 2.43.0 (scratch wb-probe/probe.sh). It refuted the design's `-c` list
  in three places:
  - `git log` ran the repo's `gpg.program` (`log.showSignature=true`), and `%G?` in a format runs it even
    with `--no-show-signature`;
  - a submodule's own `filter.*.clean` fired under status, because the top-level scan cannot see
    submodule config;
  - `-c 'filter.a=b.clean='` did not blank a driver named `a=b`, while `GIT_CONFIG_COUNT` did.
- The positive control (no hardening) fired fsmonitor, post-index-change, sub-fsmonitor and
  filter-process, so the green results are not vacuous.
- Terminal and tree facts behind the ticket:
  - `desktop-pty.js:126` spawns at home, and `create` (`:161-171`) takes no ticket and returns `null`
    when the window is full;
  - the renderer opens a folder by typing cd into the newest shell (`terminal-client/main.ts:33-62`);
  - `filesCsp()` already allows `worker-src 'self' blob:`;
  - `MonacoEnvironment` already has a JSON router (`theme-editor/model/monacoJson.ts:31-42`).

## Decision

- **Issues hidden and Output dropped: PROCEED** (WB1–WB2).
- **U1: PwC** (WB3–WB16).
  - Open in Terminal uses a single-use, sender-bound, 30 s ticket minted in main.
  - The cwd is a realpath inside the root, re-resolved and compared at create.
  - A bad ticket spawns nothing.
  - Copy path goes through main and refuses C0/DEL.
  - Reveal is `showItemInFolder` only.
  - The typed-cd path is retired.
- **U2: PwC** (WB17–WB23).
  - One worker router, no network, and the 2307/2792 suppression carries a Caveat.
  - Memory is measured against amendments 2 and 3 (WB58–WB72), as package PSS after a 5 s settle
    with no forced GC (amendment 4, WB74), deltas inside one run on the medians of 5 quiet runs
    paired with develop's: one TS tab only ≤ tree + 130 MiB, ten TS tabs 30 s after the last switch
    ≤ tree + 200 and ≤ develop's tree median + 200, 1000 a hard stop, ≤ 30 MiB per parked frame
    over ≥ 3. Tree only is INFO. All tabs closed is back within 60 of the tree only.
  - Amendment 4 (WB73–WB77): TS/JS problems are off by default and a switch in Settings, Editing;
    a platform turns them on by default only after 5 paired medians meet WB75.
- **U3 read: PwC** (WB24–WB32, WB35).
  - Absolute git paths only, never `/usr/bin/git` or `xcrun` on a Mac. CLT is detected with
    `xcode-select -p`. The floor is 2.32.
  - Hardening goes through `GIT_CONFIG_COUNT` and adds signature, gc and submodule keys.
  - The global config is empty; owner identity and excludesFile are read with `config --get`.
- **U3 write: PwC** (WB33, WB34, WB36). It waits on the canary being green on Linux, Mac and Windows. The
  commit box says hooks do not run.
- **push, pull and fetch: refused for v1** (.out-of-scope/asap-local-git-network-ops.md).
- **isomorphic-git: refused.** It is a new dependency that would write the owner's index, and the system
  git passes the canary.
- **U4: PwC, Windows refused for v1** (WB37–WB44).
  - The id carries the listing hash.
  - The box shows script bodies and the runner's side config files.
  - Keys are POSIX-quoted.
  - The input is the hashed buffer.

## Alternatives

- **isomorphic-git or a JS reader.** Costs a rung-6 dependency, risks writing index v4/split/sparse
  wrong, and is slow on large trees.
- **Keep `-c` with the design list.** Executes repo code on open (F1–F3, measured).
- **lstat re-check only.** Lets a middle-directory swap move the shell out of the root.
- **Index-only task id.** An approved id can run a different script after an edit.

## Consequences

- Shipping order:
  1. Issues/Output;
  2. frame menus;
  3. host actions + ticket;
  4. Problems (may run in parallel with 3);
  5. git read;
  6. git write after the 3-OS canary;
  7. tasks after the UK7 measurement.
- The `desktop-pty.js` header changes meaning: the cwd is home or a main-resolved realpath from a ticket.
  TP3 and TP4 stand.
- Disclosed residuals:
  - a git-aware shell prompt runs repo fsmonitor in a terminal opened there, as typed cd does today;
  - a realpath→chdir race exists (the cwd grants no privilege);
  - `safe.directory` from the global config is not honoured (fails closed);
  - gitfile repos are refused.
- Any new git argv or config change re-runs the canary in the same PR.
