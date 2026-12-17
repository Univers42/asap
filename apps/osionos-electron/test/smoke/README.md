# Electron smoke (C15)

Drives the real `main.js` with Playwright `_electron` inside a container (xvfb + openbox, no docker
socket, `--network host`). The demo password goes host -> fifo -> container stdin only.

    sh apps/osionos-electron/test/smoke/run-smoke.sh full     # runs
    sh apps/osionos-electron/test/smoke/run-smoke.sh local    # prints SKIP (reason inline)
    sh apps/osionos-electron/test/smoke/run-smoke.sh files    # prints SKIP: see native-smoke.sh below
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
- Local and files editions (SKIP). Windows/macOS.
- Writes: it creates one page titled `smoke-<id>` in the demo account; nothing deletes it.

Ponytail: selectors are copied from `apps/osionos/app/tests`; a renamed label reads FAIL (noisy, safe).
The 30 s waits are for a cold app + live bridge; a slow host reads FAIL, never a false PASS.

## Files edition (`native-smoke.sh files`, groot ADR 0092)

    node apps/osionos-electron/native/build-codec.mjs              # native/.generated/omdCodec.mjs
    bash apps/osionos-electron/test/smoke/native-smoke.sh files    # exit 1 if any check FAILs

It runs the unpacked app, with no backend, under Xvfb in a container with its own network
namespace and drives it over CDP. It needs the image `osionos-electron-frontend:files`
(`VITE_API_URL=app://osionos`). The work copy lives in `NATIVE_SMOKE_WORK` (default
`${TMPDIR:-/tmp}/asap-native-smoke`), and output lands in `$NATIVE_SMOKE_WORK/out`.

- `signed-in-by-handoff`, `single-owner-ui`: the owner is signed in with no form, and the cloud
  features are hidden.
- `page-created-from-the-app`, `json-only-writes`, `sidebar-lists-the-file`,
  `outside-file-appears-live`: pages are `.omd` files in `~/Documents/ASAP`, both ways.
- `no-tcp-listener`: nothing listens in the container's network namespace.
- `errors`, `csp-violations`: counted from the console, the log and every HTTP response >= 400.
- `ram-budget`: PSS of every process against `NATIVE_SMOKE_BUDGET_MIB` (default 800).
- `this-computer-*` (`SMOKE_DISK=1`, set by `native-smoke.sh files`; fixture
  `files-disk-fixture.mjs` grants `~/Local` read-only): the menu at the pointer, Allow edits through
  main's box, rename from the menu and by F2, Delete to the Trash or refused when there is none
  (printed as INFO `u8-trash`), a symlink delete refused with its target unchanged (LF61 v), a
  folder holding `.git` refused (LF61 iii), and no frame errors. Shots land in `$NATIVE_SMOKE_SHOTS`.

- `web-tab-*` (groot ADR 0111, `web-tab-check.mjs`): the web tab, driven through the page's
  `osionosDesktop.browser` and probed inside the view's own CDP target. Two `node:http` servers on
  127.0.0.1 stand for the owner's network: the owner opens a page on one; the other is the target of
  every probe from the public page, `https://example.com/`, and its request log must stay empty.
  A name that resolves to loopback counts as the owner's own network by design, so a public page
  cannot be faked locally.
  - `web-tab-offered` (BD6): offered exactly when the sandbox is on. The container runs
    `--no-sandbox`, so there the tab is absent (PASS) and the other web-tab checks are SKIP.
    The tour must have it.
  - `web-tab-nothing-before-open` (WM1): no view target exists before the first open.
  - `web-tab-loads-typed-address`, `web-tab-owner-may-open-loopback`: an owner-typed
    `127.0.0.1:<port>/typed` loads, and the server sees it.
  - `web-tab-page-sees-no-app` (BD4): no `osionosDesktop`, `require` or `process` in the page,
    `app://` fetches reject, and `open` refuses an `app:` address.
  - `web-tab-public-page-cannot-reach-loopback` (BM1/BM4): a fetch, an `<img>`, an `<iframe>`, a
    `WebSocket` and a blob worker. A worker that example.com's CSP refuses is recorded, not failed.
  - `web-tab-public-page-cannot-move-tab-to-loopback` (BM2): `location.href` to loopback is
    reported `blocked` and never arrives.
  - `web-tab-router-unreachable` (BD5): runs only when a router runs; with no database attached
    there is none, so it is SKIP with that fact.
  - `web-tab-public-name-resolving-to-loopback`: a move to `localtest.me` (a public name that
    resolves to 127.0.0.1) never arrives.
  - `web-tab-closes-clean` (WM4): the target goes away within 5 s of `close`.
  - `web-tab-memory` (WM5): the process tree's memory (Linux PSS, macOS RSS, Windows working set)
    at start, open and after close. It FAILs at +250 MB open or +100 MB after close.

  The three public-page checks need an outside network. Without one (the local container) they are
  SKIP. Under `SMOKE_TOUR=1` (the three-OS tour) a SKIP of any of them FAILs the run. The pure rules
  have a unit test: `node --test apps/osionos-electron/test/smoke/web-tab-rules.test.mjs`.

Does NOT check: Windows or macOS (the desktop tour workflow does, without RAM and TCP), a
packaged `.deb`/AppImage (it runs unpacked), or memory after long use. For the web tab: the
launcher rows, the placeholder's position, focus, or a redirect from a public page to loopback (no
public page we control can redirect).

## Attached databases (`native-smoke.sh files-db`, groot F14 ruling D2/D3)

    bash apps/osionos-electron/build-router.sh apps/osionos-electron/router-runtime/data-plane-router
    bash apps/osionos-electron/test/smoke/native-smoke.sh files-db

A `postgres:16-alpine` sidecar with a random password and a two-row table shares the app's
network namespace. Ctrl+Shift+D opens the databases window, an attach there starts the router on
127.0.0.1 only, the app lists it with no DSN and reads its rows through `/api/databases`, and a
detach stops the router. Does NOT check: engines other than PostgreSQL, or the attach typed into
the window's form (it goes through the window's preload bridge).

## Machines over SSH (`native-smoke.sh machines`, machines-ssh rulings MS17/MS22/MS34)

    NATIVE_SMOKE_FRONTEND=osionos-electron-frontend:files-machines \
    NATIVE_SMOKE_EDITOR=<renderer checkout>/build/editor \
    SMOKE_ROUTER=<a data-plane-router binary> NATIVE_SMOKE_SHOTS=<dir> \
      bash apps/osionos-electron/test/smoke/native-smoke.sh machines

The image adds openssh. Private sshds (`test/support/sshd-fixture.js`) run in the app's network
namespace on loopback. R serves a home with nested folders, a text file, a unicode name and a
symlink out of the folder. R2 has its own host key. W writes its DEBUG1 log to a file. The
client key is at ssh's default identity, so the app runs with its ruled argv and no test flag.
`machines-smoke.mjs` drives the real app over CDP and answers main's native boxes with xdotool:
- a–c `explorer-*`, `form-*`, `post-carries-the-reordered-routes`, `machine-ready-on-route-2`:
  the Add a machine form, the ▲▼ order sent as-is, boxes 1 and 2, and the section ready on
  route 2 after a dead route 1.
- d `machine-frame-served-with-its-id`, `folder-browser-*`, `no-hidden-folders-*`, `tree-*`,
  `outside-symlink-not-followed`: the frame's folder browser (no hidden folders, MS22), box 3,
  the tree with the unicode name, and the link out not followed.
- e `file-opens-as-a-tab-with-its-text`, `row-menu-opens-at-the-pointer` (inside the frame),
  `row-menu-holds-writes-while-read-only`, `allow-edits-turns-writes-on` (main's box),
  `save-lands-on-the-machine`, `save-keeps-the-file-mode`, `new-file-from-the-row-menu`,
  `new-folder-from-the-area-menu`, `f2-rename-lands-on-the-machine`, `rename-the-tab-follows`,
  `drag-moves-a-file-into-a-folder`, `delete-key-removes-the-file-on-the-machine`,
  `delete-box-names-the-machine` (and says it cannot be undone), `declined-delete-changes-nothing`,
  `shared-path-save-refused`: each write is judged by R's bytes on disk.
- e2 `hidden-frame-right-click-holds-writes`, `hidden-frame-f2-sends-nothing`,
  `hidden-frame-delete-sends-nothing`: with the tree frame at opacity 0, no write reaches R.
- f `file-made-on-the-machine-appears`: within 12 s.
- g `roam-*`, `other-machine-sees-no-login-attempt` (MS34): a route that answers as another
  machine is skipped with a note, and its log shows no userauth/Accepted/Failed line.
- g2 `roam-folder-shown`, `machine-copy-*`, `machine-cut-*`, `machine-cut-back-*`,
  `machine-paste-leaves-no-temp` (MW21–MW32): two copies Studio → Roam (the second as
  "clip-me copy.txt"), a cut each way, main's box answered, the source kept while it is up.
  Every fixture machine serves the same disk, so this proves routing and boxes, not two disks.
  `clip-before-*-visibility` (INFO) says whether each frame reads itself unobscured, and what
  the page draws over its corners: a frame that never arms shows why there.
- h `needs-key-line-and-connect-button`; i `declined-add-*`: a no in box 1 leaves no section,
  no record and no ssh started.
- j `forget-*` (MS17): the section, the ssh child and the pinned key go, and the file tab says
  the file is gone.
- k `errors`, `csp-violations`, `http-answers-400-and-up` (lists each; only the declined add's
  403 is expected), `no-tcp-listener`, `pss-total` (INFO).

Shots: each step in the light theme, plus one dark Explorer and one dark modal.

Does NOT check: the text inside a box (Xvfb gives it no name; the outcome is judged instead),
a real network change (roaming ends the ssh child, so the timeout path is not run), an ssh that
lives under 50 ms (the /proc sampler misses it), what a frame logged before it was attached, the
text of the escape link's tab, a passphrase key or an agent, or macOS/Windows ssh.

## Server profiles (`native-smoke.sh profile`, groot ADR 0091 L14/L15)

    bash apps/osionos-electron/test/smoke/native-smoke.sh profile

This mode presets a custom server profile (a stand-in page on `127.0.0.1:8099`) and checks from
inside that page:
- `no-desktop-bridge`: `window.osionosDesktop` is undefined, so there are no window controls, no
  terminal and no IPC.
- `no-app-relay`: `app://osionos/__baas` is unreachable from the profile's partition.
- `no-local-backend`: the bridge does not answer and no router process runs.
- `navigation-pinned`: asking for another origin leaves the page on the server's own.

A mutation (the remote window given the local preload) turns `no-desktop-bridge` to FAIL and the run
exits 1. Switching servers is `Ctrl/Cmd+Shift+S`. The choice is saved and the app relaunches, so a
process only ever serves one profile.

Does NOT check: the real beta or production servers (they need the tailnet), or an https
custom server (it takes the same code path as this http loopback one).

## Permission default (`permission-default-smoke.mjs`, groot ruling native-views NV0/NV3)

    cd apps/osionos-electron
    SMOKE_NO_SANDBOX=1 SMOKE_CDP_PORT=9361 node test/smoke/permission-default-smoke.mjs   # this checkout
    node test/smoke/permission-default-smoke.mjs <packaged executable>                    # a build

A copy with a throwaway HOME, config and documents folder, no session bus, fake capture devices
and `--ignore-certificate-errors` (for its own self-signed frame server only) runs twice. Its
main page, the Explorer's `app://files` frame and an injected cross-origin https iframe each ask:
- `desktopVideo`, `screenVideo`, `desktopBoth`: `NotAllowedError` everywhere.
- `camera` refused everywhere; `mic` opens in the main page only (`ok audio:Fake Default Audio
  Input`, the voice recorder's `{ audio: true }`).
- clipboard: the main page writes and reads back (paste); a subframe is refused, by the handler
  ("permission denied") or, for the undelegated Explorer frame, by the permissions policy.
- `desktopAudio` last: Chromium kills the asking renderer (`bad IPC message, reason 263`), which
  counts as refused. Order https → main → Explorer: the Explorer frame's kill makes the files
  host's sweep throw in the main process, and its modal error box stops DevTools.

The `fake-ui` run adds `--use-fake-ui-for-media-stream`: camera and mic then open in the main page
and the https iframe before any handler is asked (INFO), while screen and desktop asks stay
refused: their refusal does not rest on a missing media prompt. Fullscreen, notification and
geolocation are printed as INFO (outside the NV2 allowlist).

Does NOT check: a real microphone (fake devices), the web tab partition without the sandbox (SKIP,
BD6), the other partitions (`test/desktop-permissions.test.js` covers them), or macOS.
