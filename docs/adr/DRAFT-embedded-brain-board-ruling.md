# DRAFT. ASAP Local serves the graph and whiteboard from main over files; boards live in `.whiteboards/`

- Status: proposed (draft). devil: all three units PwC (EB1–EB27); D1 option A and D2 as written BLOCKED.
- Date: 2026-12-16 · Deciders: devil (ruling); the desktop builder

## Context

- Every file event under a root except the lock and `*.asap-tmp`, dot-folders included, reconciles the store (`workspaceWatch.mjs:14,30`).
- A page's children live in `<file minus .omd>/` (`pageFiles.mjs:23`), so a page titled "Whiteboards" owns `Whiteboards/`. Leading dots are stripped from names (`workspaceFs.mjs:15`) and the walk skips dot-folders (`:205,233`).
- `linksOf` keeps every `[[page:…]]` hit, unbounded (`pageSummary.mjs:42-54`). `/api/graph/data` rebuilds on main per request (`localApi.mjs:67,154`).
- An unparseable colour becomes black; an `oklch`/`color(srgb…)` readback becomes grey (`colour.ts:35-46`). osionos themes use `color-mix` and `oklch`.
- Server contract: 2 MiB scene, 512 KiB PNG, 20k elements, 428/409, 422 shrink guard (`bridge-whiteboard.mjs:44-69,204-274`). The client never sends `workspaceId`.
- Unknown: wasm freed on unmount; board RSS at 20k pages (about 75 MiB left under 800 MiB).

## Unit 1, graph routes: PROCEED-WITH-CONDITIONS

Right seam, but one synced page can grow an unbounded Set in main.

- EB1: ≤256 distinct links per page, ids ≤128 characters in page-id shape; test a mention-flood page and one huge id.
- EB2: bound total edges; answer `truncated: true` past it.
- EB3: `/api/graph/data` at 20k pages × ~5 links: ≤100 ms p95 on main, bytes recorded; over budget, cache per store generation or build off main.
- EB4: `native-smoke.sh` records the RSS delta at 20k pages, inside 800 MiB.
- EB5: prove relation and tag edges appear, or add a `Caveat:` saying pages only.

## Unit 2, host theme and chrome: PROCEED-WITH-CONDITIONS

Additive behind a feature test; the trap is silent black.

- EB6: `HOST_API` stays 2; osionos sets `theme` only if `"theme" in element`.
- EB7: a colour counts only if it survives the renderer's normaliser under two reset values and `rgbaOf` reads it; otherwise the field keeps its default.
- EB8: the host resolves `color-mix`, `oklch` and `var()` to `rgba()` first. Test with a color-mix theme.
- EB9: values go through `setTheme`/`setProperty`, never CSS text; refuse `url(`, `var(`, `expression`, over 64 characters.
- EB10: the host theme never enters the user's appearance; `null` restores the saved choice exactly (test).
- EB11: the MutationObserver disconnects on unmount.
- EB12: pin the pack by digest and submodule sha; verify the digest before re-pinning.

## Unit 3, embedded whiteboard: PROCEED-WITH-CONDITIONS; D1-A and D2 BLOCKED

Per-file boards fit; option A collides with page children and each save reconciles main.

- EB13 (D1 A′): `<workspace>/.whiteboards/<slug>.board.json`: synced, unwalked, owned by no page. B (`.asap` is cache) and C (userData unsynced) refused.
- EB14: the watcher ignores `.whiteboards/`; test that a save leaves the store fresh.
- EB15: the board store sweeps its own temps.
- EB16: ADR 0100 external folders get boards only behind their Allow-edits gate, or not this unit.
- EB17 (D2): a per-mount client passes the page's `workspaceId`; a slug in two workspaces answers 409, never a guess.
- EB18 (D3): own route table and verifier; neither the board bearer nor the app JWT passes the other's check. ≥128 bits from `crypto`, 5 minutes, cleared at logout, server rate buckets.
- EB19 (D4): one shared module holds the server limits and `parseScene`; 32 MiB refused.
- EB20: validate on read of a synced file too; ignore the slug inside the file.
- EB21: slug matches `^[a-z0-9]{8,32}$` before it becomes a path, then `resolveInside`.
- EB22 (D5): per-slug lock in main; 428 without If-Match, 409 on mismatch.
- EB23: keep the 422 shrink guard.
- EB24: atomic writes; PNG magic check; DELETE soft, or prove the library never calls it.
- EB25: flag off by default until 20 open/close cycles return heap and RSS to baseline.
- EB26: likewise until board RSS at 20k pages measures inside 800 MiB.
- EB27: export zips pages only without a JWT (`GeneralPanel.tsx:94-110`); an issue tracks it, nothing claims boards export.

## Risk axes

Blast / reversibility / cost / confidence: U1 2/2/3/3, U2 2/2/2/3, U3 3/3/4/4.

Worst: U3 cost and confidence (synced board files, unmeasured wasm, main stall per save).

## Refused (`.out-of-scope/`)

`whiteboards-visible-folder-in-workspace-root.md`, `whiteboard-first-workspace-default.md`, `local-board-size-cap-above-server.md`.

## Amendment PG (2026-12-16): the thumbnail PUT through the JSON-only gate

Context: every `PUT …/boards/<slug>/thumbnail` (`image/png`) answers 415 `json_only` at
`desktop-app-protocol.js:130-137` before `localBoards.mjs:188-197`. The gate already passes
DELETE without JSON on the reasoning this exception uses: a non-safelisted method is always
preflighted, so the JSON rule only binds POST. `app` is `corsEnabled` without
`allowServiceWorkers` (`main.js:47`).

Alternatives: route table declares its raw writes (spreads a gate policy across modules);
drop the content-type rule for every non-POST (wider than the defect).

Verdict: PROCEED-WITH-CONDITIONS, PG1–PG8 (gate owns a path-pinned exception, gate slug class
tested against `contract.SLUG`, negative unit matrix, real-app smoke proving a cross-origin PUT
never reaches the handler). Risk 2/1/2/3; worst is confidence (preflight on the custom scheme
is asserted by the gate comment, not measured).

## Amendment CS (2026-12-16): drop `corsEnabled` from the `app` scheme

Context (real app, Electron 44.8.0; probe logs board-probe-8/9 in the session scratchpad):
- Flag on (`main.js:47`): a loopback page framed by the app PUT the picture `204 basic` and read
  `GET app://osionos/index.html` as `200 basic` (probe-8:11); a `sandbox="allow-scripts"` frame
  inherits CSP `'self'` = `app://osionos` and PUT it 204 (probe-8:6). No OPTIONS is ever sent and
  foreign requests carry no Origin: the preflight that the WHY (`desktop-app-protocol.js:121-131`),
  PG and the DELETE pass rest on does not exist on this scheme.
- Flag off: every CORS-mode foreign request fails in the sender, `cors=CorsDisabledScheme`, before
  the handler (probe-9:12-26), sandboxed frame included (:6). A no-cors `text/plain` POST still
  reaches the handler and gets `415 json_only` (:19-20). The app's own PUTs land (:5), errors 0 (:39).
- Probe-9 still says `file CHANGED` (:6) with no foreign success: 4 thumbnail 204s for 3 smoke PUTs
  (:36), so the app's own save lands after `kept` (`files-steps-board.mjs:103-104,153`). Inference.
- `app://files`/`app://terminal` never reach the scheme (own `connect-src 'self'`, `desktop-app-protocol.js:20-39`);
  the `createIsolatedWorld` lanes (`files-steps-board.mjs:125,138`) kept that policy (probe-9:6).
- Editions are `files|local|full` (`desktop-guards.js:9-15`); "beta" is a remote profile
  (`desktop-profiles.js:12`) in its own partition. FULL runs webSecurity on (`desktop-guards.js:7,23-26`),
  serves `app://osionos` + `/__baas` on the default session (`main.js:262`) and calls
  `https://localhost:4000` cross-origin (`build.sh:85`). LOCAL runs webSecurity off: flag moot.

Risk 3/2/2/3 (blast: every edition, FULL sign-in · reversibility: one line, but it ships · cost: a
broken boot is loud · confidence: FULL outbound and `app://terminal` unmeasured, smoke confounded).
Worst: confidence. Keeping the flag is cost 4: any framed or sandboxed page reads and writes `app://osionos`.

Verdict: PROCEED-WITH-CONDITIONS, CS1–CS9.
- **CS1** — `app` privileges become a named export of `desktop-guards.js` registered by `main.js`.
  A unit test deep-equals its key set to `standard, secure, supportFetchAPI` (any later
  `corsEnabled`/`bypassCSP`/`allowServiceWorkers` fails) and finds no inline `app` privileges in `main.js`.
- **CS2** — The WHY at `desktop-app-protocol.js:116-134` states the measurement: no preflight;
  PUT/DELETE/JSON leave only in CORS mode, refused in the sender (`CorsDisabledScheme`); no-cors
  POST and every GET still reach the handler without Origin, json_only is the POST's only stop.
  `Caveat:` the PG exception and the DELETE pass are safe only while CS1 holds. Supersedes PG8's
  comment text; PG8's slug Caveat stays.
- **CS3** — OPTIONS/foreign-Origin refusal, json_only and the PG exception unchanged; PG matrix green.
- **CS4** — The smoke rules per attempt, not on `same(after, kept)`: the sender rejects AND CDP on
  the sender's own target logs `loadingFailed` with `corsErrorStatus` `CorsDisabledScheme` and no
  `responseReceived` for that requestId. Each lane sends its own bytes (`sendPicture` returns
  them); right after the lane the stored picture must not equal them. `kept` goes, or is taken
  once the app's own save settles (no thumbnail PUT for 2 s).
- **CS5** — Lanes: the sandboxed frame; a loopback http page framed by the app (PUT with a good
  token, JSON POST, DELETE, GET api, GET `index.html`, each per CS4); a no-cors `text/plain` POST
  that must answer `415 json_only`. `app://files`/`app://terminal` stay, labelled "sender CSP".
  Isolated-world lanes are dropped or labelled "same policy". A missing sender fails the step.
- **CS6** — Before a FULL release carries the change, a FULL real-app smoke without the flag shows
  portal sign-in, app load, one `/__baas` call and one `https://localhost:4000` call succeeding, no
  `CorsDisabledScheme` in the console. If it cannot run first, that release takes option B with
  the issue linked in the comment; the issue closes when this smoke passes.
- **CS7** — `app://terminal` opened once without the flag: modules, styles, fonts load, errors 0.
- **CS8** — Gate: whole desktop unit suite + one full files smoke, green without the flag, every
  CS5 lane non-vacuous (each shows at least one request sent).
- **CS9** — PG7(b) is replaced by PG7(b′) below.

U1: A, under CS6. The hole is the same in FULL (webSecurity on, framed loopback origins
`desktop-guards.js:45-49`, readable `/__baas` answers); B ships a known cross-origin read in a
hardened edition. B as worded also throws at boot: `corsEnabled: !IS_FILES` at `main.js:47` reads
the `const` declared at `main.js:66` (TDZ ReferenceError), so B must move the registration below 66.

PG7(b) is satisfiable only vacuously: both named senders are stopped by their own CSP before any
request, and no "handler tally" exists (the smoke's tally is main-page CDP, blind to frames and to
whose PUT it was). **PG7(b′)** — A sandboxed frame in the app page and a loopback http page framed
by the app each PUT with a good token and their own PNG bytes; each attempt rejects in the sender
with CDP `corsErrorStatus` `CorsDisabledScheme` and no `responseReceived`; after each lane the
stored picture is not that lane's bytes. `app://files`/`app://terminal` prove sender CSP only.

U2: none found. `crossorigin` loads are same-origin (`renderer/index.html:121-125`,
`renderer/terminal/index.html:9-10`, `renderer/editor/index.html:7-8`); the editor bundle at
`app://files` fetches relative `/api/fs`; editor/terminal use `app://osionos` only as a postMessage
origin check. UNKNOWN: `app://terminal` (CS7); framed loopback apps loading `app://osionos` assets
in CORS mode (sources not read; no-cors `<img>`/`<script>` would still load).

U3: 05d50dadb (2026-06-07) so "the portal's fetches pass the bridge CORS (file:// origin 'null'
was blocked)": the need was a non-null origin, which `standard` gives; `corsEnabled` governs
`app://` as a CORS target, not as a sender (my reading, unmeasured: CS6).
U4: agreed. Stamping guards `/api` only, not reads (`index.html` was `200 basic`), and has no
frame for workers. With CS1 it is optional defence in depth, not a condition.

## Amendment LK (2026-12-16): EB25 becomes a slope; the board ships in FILES

Context (session scratchpad logs; engine `c5bbf72` in the hydrawn-embed worktree):
- In the app each open/close of a one-rectangle board keeps ~355 nodes, 12 listeners, 54–60 KiB heap,
  linearly (board-probe-6:9-12; round 1 ran 0/20 cycles, so the slope covers 40 cycles). The library
  alone keeps ~848 nodes and 105 KiB per cycle (hydrawn-leak-probe.log:4).
- `whiteboard-20-open-close-cycles-give-memory-back` reads PASS on +2.2 and +2.3 MiB (probe-6:7,
  probe-12:7) because its budget is 0.5 MiB/cycle (`files-steps-board.mjs:17,123-124`). The name and
  header (:3-8) say the memory comes back. It does not.
- Calling `free()` after `destroy()`, or detaching the canvas, changed nothing (leak-probe-3/-4:105).
  So the cell has a second owner. A candidate, unproven: `schedule()` gives rAF a
  `Closure::once_into_js` that holds a strong `Rc` (`mod.rs:339-340`). `destroy()` cancels that frame
  (`:277-280`), so the closure never runs and is never freed. A frame is pending whenever
  `needs_frame()` was true (`:331`).
- The DOM and heap counters cannot see a leaked cell's scene: it stays in wasm linear memory, outside
  `usedSize`, and that memory never shrinks. A one-rectangle board shows only the floor.
- The engine loads on first open and stays cached (`files-steps-board.mjs:6-7`). It costs nothing
  until a board is opened.

Risk 2/2/3/4 (blast: board view, renderer-wide memory · reversibility: the next release flips the flag ·
cost: the renderer grows toward a crash after many opens of large boards · confidence: the owner and
the Rust-side cost per cycle are unmeasured). Worst: confidence.

Verdict: PROCEED-WITH-CONDITIONS on option A amended by LK2, with B as the fallback. B is refused as
the default: it withholds the edition's only whiteboard over a leak of ~60 KiB per open on a small board.

- **LK1:** Rename the step and its header so that nothing claims the memory comes back. Over 20 cycles,
  after the warm open and three forced collections, the step requires heap ≤ 0.25 MiB/cycle, DOM nodes
  ≤ 500/cycle and listeners ≤ 20/cycle (`Memory.getDOMCounters`). Fewer than 20 cycles fails. PSS is
  printed but not judged. The verdict prints the per-cycle figures.
- **LK2:** Before the release, one measured run on a board at the 2 MiB scene limit. Read the
  engine's wasm `memory.buffer.byteLength` (`pkg/draw_engine_bg.wasm.d.ts:3`) after open 2 and after
  open 10, and state in the run that one module instance served every open. Growth ≤ 2 MiB passes.
  If it grows more, or cannot be read, option B applies until the engine fix is vendored.
- **LK3:** File `issue-engine-leak.md` before the release, adding:
  - the rAF candidate, with the run that tells it apart: destroy with no frame pending, then `free()`;
  - the `once_into_js` sites nobody has checked (`export.rs:82,129`, `paint.rs:79`);
  - the fix direction: the closure holds a `Weak`, or destroy lets the frame run and it returns on
    `is_disposed`; destroy takes all seven handles; the host calls `free()`;
  - a done-when that includes LK2's `byteLength`.
  A host-side stopgap is a separate unit with its own before/after: null the seven setters
  (`mod.rs:233-271`) and detach the canvas.
- **LK4:** The release note says each board open/close keeps ~60 KiB and ~360 nodes until the issue
  is fixed, that restarting the app returns them, and that EB26 is unmeasured.
- **LK5:** EB25 now reads: "the board step stays inside LK1's slopes. The release that vendors the
  engine fix tightens it to baseline: nodes and listeners after 20 cycles within 1 % of the warm open,
  heap ≤ 0.05 MiB/cycle, LK2 growth ≤ 1 MiB." A vendoring release that does not tighten it is a defect.
- **LK6:** EB26 ships UNMEASURED with an issue, and nothing claims it. The 662.7 MiB `ram-budget`
  figure is not EB26 evidence: it came from a small workspace with no board open. EB26 gates the LK5
  release: a 20k-page workspace with the LK2 board open must keep app PSS ≤ 800 MiB.
