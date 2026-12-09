# Electron smoke (C15)

Drives the real `main.js` with Playwright `_electron` inside a container (xvfb + openbox, no docker
socket, `--network host`). The demo password goes host -> fifo -> container stdin only.

    sh apps/osionos-electron/test/smoke/run-smoke.sh full     # runs
    sh apps/osionos-electron/test/smoke/run-smoke.sh local    # prints SKIP (reason inline)
    sh apps/osionos-electron/test/smoke/run-smoke.sh native   # prints SKIP: see native-smoke.sh below
    MACHINE_FOLDER=$HOME/proj sh apps/osionos-electron/test/smoke/run-smoke.sh machine  # C23

`machine` opens `/machine` on this laptop's osionos-node (`127.0.0.1:4100`, started with
`--app-origin app://osionos`). It sends the emailed step-up code, then waits up to 25 minutes for
the code in `$SMOKE_OUT/code.txt`. `MACHINE_FOLDER` must hold `hello.py` (with a `def greet`) and
`notes/readme.md` (with "opened from the osionos file tree"); the file tree opens both. It checks
that the IDE window connects and that a save and a
terminal probe reach `MACHINE_FOLDER` (check the disk yourself). It also checks that no token is in
storage or the HAR (C5), and that `app://osionos` cannot reach the node directly (C7).

First run builds `renderer/` (`build.sh --renderer-only`), the image, and installs electron 32.2.7 +
playwright-core 1.49.1 into the `osionos-electron-smoke-cache` volume. Screenshots land in
`$SMOKE_OUT` (default `/tmp/osionos-electron-smoke-out`). Exit 1 if any check FAILs.

## Output
- `PASS|FAIL|SKIP <check> — <evidence>`: SKIP means the check did not run, never a pass.
- `csp-violations=<n>` + up to 10 distinct `violatedDirective blockedURI` lines: the C14 gate
  (enforce the CSP only when this is 0 across a full run). `csp-counter-selftest` proves the counter is live.
- `console-errors=<n>`: renderer `console.error` count, informational.
- `web-security`: `webPreferences.webSecurity` read from the live window (C16: on in the full edition).

## Does NOT check
- Minimize/maximize are read from `BrowserWindow` under openbox, not on a real desktop WM.
- `database-view` proves the Databases panel loads its catalog, not that a table opens or edits.
- `chat-send` proves the user turn renders (stub connector), not a real assistant reply.
- BaaS: unset `OSIONOS_BAAS_URL` means the grobase `build.sh` baked (`OSIONOS_DESKTOP_BAAS_URL`),
  else 127.0.0.1:8000, where nothing may listen; `app://osionos/__baas/*` calls are then offline
  unless you set it to a live Kong. Another account: `DEMO_LOGIN_EMAIL` plus `SMOKE_ENV_FILE`,
  a file holding its `DEMO_LOGIN_PASSWORD`.
- Local and native editions (SKIP). Windows/macOS.
- Writes: it creates one page titled `smoke-<id>` in the demo account; nothing deletes it.

Ponytail: selectors are copied from `apps/osionos/app/tests`; a renamed label reads FAIL (noisy, safe).
The 30 s waits are for a cold app + live bridge; a slow host reads FAIL, never a false PASS.

## Native edition (`native-smoke.sh`, groot ADR 0091 L9/L22)

    bash apps/osionos-electron/build-native.sh --dist      # native-runtime/ + the native frontend image
    bash apps/osionos-electron/test/smoke/native-smoke.sh  # exit 1 if any check FAILs

It runs the unpacked app with its bundled backend (postgres, gotrue, PostgREST, gateway, bridge)
under Xvfb in a container with its own network namespace, so a local stack already on
127.0.0.1:4000 cannot collide. It signs an owner up from inside the page, logs in through the
form and drives it over CDP. The work copy lives in `NATIVE_SMOKE_WORK` (default
`${TMPDIR:-/tmp}/asap-native-smoke`, about 850 MB), and output lands in `$NATIVE_SMOKE_WORK/out`.

- `owner-signup`, `workspace-opens`: the real `app://osionos` to bridge path, under the edition's
  own webSecurity and CSP.
- `csp-violations`, `cors-blocked`, `errors`: counted from the console, the log and every HTTP
  response >= 400.
- `ram-budget`: PSS of every process (Electron and backend) after sign-in, against
  `NATIVE_SMOKE_BUDGET_MIB` (default 800). Measured 2026-12-09: 638 MiB. With the budget at
  100 the check reports FAIL and the run exits 1, which shows the gate can fail.

Does NOT check: pages created or edited, the AI, the terminal (not in this edition), Windows or
macOS, a packaged `.deb`/AppImage (it runs unpacked), or memory after long use. PSS is sampled
once after sign-in, so a peak between samples is not seen.

## Native data safety (`native-backup.mjs`, groot ADR 0091 L10/L13)

    node apps/osionos-electron/test/smoke/native-backup.mjs   # after build-native.sh; exit 1 on FAIL

- `restore-identical`: boots the suite, signs an owner up, adds 20 000 rows (one `vector` column).
  It then backs up with the bundled `pg_dump`, restores into a FRESH cluster (roles from the backup's
  sidecar, then `pg_restore`) and compares the row count and content hash of every table.
  Measured 2026-12-09: 253 tables, 0 differ.
- `sigkill-x20`: kills the postmaster 20 times under insert load. Every restart must be clean and
  every acknowledged insert present. Measured 2026-12-09: 20/20, 18 599 acknowledged, 0 lost.

Does NOT check: a restore across two different majors (only one is bundled), power loss (the
kernel's page cache survives a SIGKILL), or a backup taken while Electron is being killed.

## Server profiles (`native-smoke.sh profile`, groot ADR 0091 L14/L15)

    bash apps/osionos-electron/test/smoke/native-smoke.sh profile

This mode presets a custom server profile (a stand-in page on `127.0.0.1:8099`) and checks from
inside that page:
- `no-desktop-bridge`: `window.osionosDesktop` is undefined, so there are no window controls, no
  terminal and no IPC.
- `no-app-relay`: `app://osionos/__baas` is unreachable from the profile's partition.
- `no-local-backend`: the bridge does not answer and no postgres process runs.
- `navigation-pinned`: asking for another origin leaves the page on the server's own.

A mutation (the remote window given the local preload) turns `no-desktop-bridge` to FAIL and the run
exits 1. Switching servers is `Ctrl/Cmd+Shift+S`. The choice is saved and the app relaunches, so a
process only ever serves one profile.

Does NOT check: the real beta or production servers (they need the tailnet), or an https
custom server (it takes the same code path as this http loopback one).
