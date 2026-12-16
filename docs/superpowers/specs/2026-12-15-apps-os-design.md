# Apps OS — the marketplace becomes osionos's app desktop (design)

Date: 2026-12-15 · Scope: osionos app (`apps/osionos/app`) + desktop (`apps/osionos-electron`) + bridge · Status: approved by the owner 2026-12-15; devil ruling (prefix AO) pending in S0.

## Context

The owner wants the marketplace to become an operating-system-like desktop *inside* osionos.
Three clusters: **Public** (anyone finds/installs), **Widgets** (embedded pieces, add/remove),
**Private**. Every app has a real address (network → host IPv4/IPv6 → port …). Someone who does not
know that can **drag the app in** from their computer: the form fills itself and a **health test**
proves the app answers. Companies say **yes/no** to apps through osionos. An app starts **in the
background** and comes forward only through osionos's interface, only when it should.
**No interaction may cost more than 20 ms.**

Decided with the owner 2026-12-15:

| Question | Answer |
|---|---|
| What is an app | **Web apps at an address** (anything serving a page on network:host:port). No native programs. |
| Who owns a private app | **Both**: a personal shelf and a workspace shelf. |
| Who says yes/no | **Hierarchy of ownership**: every user is the admin of their own space (userspace) until invited into a workspace; inside a workspace its owner/admins decide. What a scope owns, only that scope owns. |
| Where widgets live | **Both**: tiles on the Apps desktop and blocks inside pages. |
| Approach | **A — the desktop app is the OS**; the web build is a limited window onto it. |

What exists (read 2026-12-15, osionos app 13b998619, groot develop ef2a571c8):
- Catalogue + per-user install map + custom Link apps: `src/features/marketplace/model/{appMeta,useMarketplaceApps,useInstalledApps,launchPolicy,installedAppLauncher,customApp}.ts`, panel `src/widgets/activity-rail/ui/panels/MarketplacePanel.tsx`, `AddAppSheet.tsx` (Link only; Embed/Integrate "Coming").
- Address rule shared by app + bridge: `scripts/bridge-custom-app-rules.mjs` (`normalizeAppAddress`, private/CGNAT/ULA classification). Desktop reach labels: `apps/osionos-electron/native/reach.mjs` (node:net BlockList).
- Apps open as sandboxed iframe tabs: `widgets/embed-app/ui/EmbedFrame.tsx` (load-grace stall message), tab kind `embed`.
- Native view laid over a page placeholder (terminal, ADR 0097): `apps/osionos-electron/desktop-terminal-view.js` + `src/widgets/workbench/{ui/TerminalViewSlot.tsx,model/terminalView.ts}` (per-frame rect, 9-point occlusion → hide).
- Simple browser (WebContentsView per tab, detach) designed + ruled, **not built**: `docs/superpowers/specs/2026-11-20-simple-browser-design.md`, `docs/adr/DRAFT-simple-browser-ruling.md` (SB1–SB27).
- ADR 0087: the server never fetches private/LAN/CGNAT/Tailscale addresses; publishing needs a real review queue; check probe = unit U4 after guard convergence U2.
- Workspaces: roles owner/admin/editor/viewer (`models/osionos-bridge-migration.sql:39`). No userspace concept exists. grobase orgs/RBAC (`apps/grobase/wiki/architecture/contracts/orgs-rbac-design.md`) is grobase's own control plane (orgs above tenants), not osionos workspaces.
- ASAP Local (files edition) serves **no** `/api/marketplace/*` route (`native/localApi.mjs`), so its marketplace reads "unavailable" today. Editions: files / local / full (`desktop-guards.js:9`).
- Home variants `dashboard|graph|database|workspace` (`widgets/home-variants/model/homeVariantStore.ts`); `@tanstack/react-virtual` installed; Electron 44.8.0.

## Premise corrections (stated, not asked)

1. **20 ms = interaction to first visible response** (p95, packaged build, Linux + Mac). A cold remote
   app's own network load cannot fit (a TLS handshake alone is longer); the interaction still answers
   within 20 ms by showing the warm view or its snapshot while the load finishes in the background.
   That is *why* background-first is load-bearing.
2. **Health is per observer.** A LAN app is up from the office and down from home. Health is computed
   on the user's device and kept there; the server stores addresses, not reachability (except a
   public-catalogue badge probed from the server through the egress guard).
3. **Widgets are always iframes.** A native view paints above the DOM and cannot scroll or clip inside
   a page. A widget therefore needs a frameable widget URL; full windows use native views.
4. **Self-signed LAN certificates fail.** SB17 refuses invalid certificates; the health test names
   the failure ("certificate not trusted — trust its CA in the system") instead of a blank pane.

## Architecture

OS concept → osionos:

| OS | osionos |
|---|---|
| process | app instance = one `WebContentsView` (desktop) or iframe (web) |
| scheduler / memory manager | warm pool: background → shown → frozen → discarded (Chromium Page Lifecycle states) |
| window manager | existing workspace grid (tabs, splits) + SB detach to own window; no floating WM |
| desktop / dock | Home variant `apps` + top-bar launcher entries |
| package manager | marketplace Public cluster |
| sideloading | drag-to-add / Add app sheet → Private cluster |
| users / MDM | scopes: userspace (self-admin) ⊂ workspace (admin yes/no) |
| network stack | per-app ordered endpoints + health probe |
| notifications | attention signals (title/favicon/audio) → badge; never focus stealing |

```
renderer (osionos page)                 desktop main (ASAP Local / full)
 Apps desktop ─ launch ─► app tab ─slot rect─► AppHost: Map<id,{view,state,snapshot}>
 marketplace  ─ drop ───► parse (pure)          ├ LRU warm pool (count + measured MB cap)
 launcher     ─ open ───► tab                   ├ per-app partition persist:app:<scope>:<id>
                                                ├ HealthProbe (min-heap scheduler)
 web build: same tab, EmbedFrame backend        └ attention events → badge
 bridge: records, approvals, public-only probe (egress guard), never private addresses
```

### 1. App record v2 (additive, backward compatible)
New keys read only in `appMeta.ts` (`readAppMeta` stays the single read point):
- `endpoints`: ordered `[{ id, label, network: loopback|lan|tailnet|vpn|public, scheme, host, port, path, healthPath? }]`.
  Absent → one endpoint derived from `launchUrl` at read time (no data migration). Each endpoint
  passes `normalizeAppAddress`. Resolved IPv4/IPv6 lists are *observed* by the probe, not stored.
- `surfaces`: `{ window: boolean, widget?: { path, w, h } }`. `window:false` = runs in background /
  as widget only ("forward only if the app wants that").
- App info panel ("Get Info"): host, resolved A/AAAA, port, scheme, network class (reach labels),
  endpoint in use, TLS issuer/expiry, latency per stage, last check.

### 2. Scopes and approvals
- Scope kinds: `public` (catalogue), `workspace:<id>`, `user:<id>` (implicit userspace; the user is its owner/admin).
- Rule: an app is visible/launchable in context C iff approved in C's scope. Lookup = `Set<appId>` per scope, O(1).
- Userspace: adding/installing = approving (self-admin). Workspace: owner/admin decide; a member's request waits as pending in the workspace's Settings queue (feature-placement rule: consoles in Settings). Personal apps never appear in a workspace and vice versa.
- A changed address on a workspace app returns it to pending (extends RL23).
- Storage (my call, confirmed in the S0 ruling): personal apps = today's custom rows (owner-only);
  workspace apps = marketplace rows carrying a `scope: workspace:<id>` property, served only to that
  workspace's members; approvals in a new `osionos_app_approvals(scope_kind, scope_id, app_id,
  decision, requested_by, decided_by, decided_at)` table, PK (scope_kind, scope_id, app_id).
- Enforced on the bridge (address returned only to approved + member), re-checked by AppHost (refuses an unapproved id). ASAP Local = userspace only, files-backed.
- ASAP Local and the Public cluster (my call): it shows Private + Widgets first; reading the hosted
  public catalogue from ASAP Local needs an anonymous read route and an outbound-call ruling, decided in S0.

### 3. AppHost (desktop main, new `desktop-app-host.js`; extends the SB design)
- Lifecycle: `launch` creates the view **unattached**, `loadURL` through the SB http(s) gate → runs in background. `show` = `addChildView` + `setBounds` from the slot rect; `hide` = remove/`setVisible(false)`.
  Freeze idle background views (CDP `Page.setWebLifecycleState` via `webContents.debugger`, per spike); discard under the pool cap, keeping URL + `capturePage` snapshot.
- Pool: LRU on `Map` insertion order (O(1) touch/evict), capped by count and by `app.getAppMetrics()` memory; the numbers come from the spike, not guessed.
- Isolation: one persistent partition per (scope, app); deny-all permission/device/download handlers; no preload; sandbox gate (SB1: off when Chromium runs `no-sandbox`); LAN never through system proxy (SB16).
- Attention: `page-title-updated` (unread counts), `page-favicon-updated`, audio state → badge on the app icon + optional toast "X wants attention — Show". The app never takes focus itself.
- Removing an app deletes its partition (logins) after an explicit confirmation (data-loss rule).

### 4. Native-view slot library (extract before the third copy)
Lift the rect/occlusion logic of `TerminalViewSlot.tsx` + `terminalView.ts` into
`src/shared/lib/native-view-slot/` (terminal, app tabs, later the SB browser all use it). Terminal
behaviour and tests unchanged.

### 5. Health probe
- Where: desktop main for every endpoint the user/workspace added (any network); bridge for public
  catalogue endpoints only, through the converged guard (ADR 0087 U2 → U4); web build for private
  addresses = browser-side advisory probe (RL8), labelled advisory.
- Stages with timings: DNS (`dns.lookup all` → A/AAAA) → TCP (`net.connect` `autoSelectFamily`,
  Happy Eyeballs RFC 8305, stdlib) → TLS + HTTP via `session.fetch` on the app's own partition
  (same proxy rules and OS certificate store as the view) → frameability (web only) → Web App
  Manifest (name, icons) for autofill.
- Scheduler: one binary min-heap keyed by next-check time + one timer (O(log n) per reschedule),
  bounded concurrency, backoff `min(base·2^k, cap)` with full jitter, hysteresis (down after 3
  consecutive failures, up after 1 success). Probe only visible/launched apps plus a slow sweep;
  re-probe all on network change/resume. Endpoint choice: first healthy by priority with the
  machines feature's 1.5 s preferred-route grace (locate that code on origin/develop first).
- Privacy: results for private addresses never leave the device (no LAN oracle for a workspace admin or the server).

### 6. Apps desktop, marketplace, launcher
- Home variant `apps` (`homeVariantStore.ts` + `HomeTabView`): virtualized icon grid
  (`@tanstack/react-virtual`) grouped by cluster, live health dot per tile (zustand selector per
  appId, so one tile re-renders), widget tiles area.
- Tab kind `app` (`layoutTree.ts`, `PaneContent.tsx` guard, excluded in `layoutSync.ts` like SB's
  `tabToActivePage` fact), `src/widgets/app-pane/` with a backend switch: desktop view vs `EmbedFrame`.
  App-pane chunk prefetched on idle so the first open does not pay a chunk load.
- Marketplace panel: three clusters Public · Widgets · Private (Mine / <workspace>); Add app sheet gains endpoints.
- Launcher: approved apps contributed as data to the existing top-bar palette ("open CRM").

### 7. Drag to add
- Drop zone on the Apps desktop and the marketplace panel; CSS-only drag-over highlight.
- Pure `parseDroppedApp()` (size cap 64 KiB, nothing executed): `text/uri-list`, URL text, `.url`
  (INI `URL=`), `.webloc` (XML plist; binary plist per spike), `.desktop` `Type=Link` (`Exec=` never
  run), Mac Chrome-installed web app shim (`Info.plist` `CrAppModeShortcutURL`, desktop only).
  Desktop files arrive via `webUtils.getPathForFile` in preload, read in main.
- On drop: a card appears at once with host/port and "checking…"; probe + manifest fill name/icon;
  saved to userspace immediately, to a workspace as pending.

### 8. Widgets
Widget surface = iframe of the record's widget URL, same sandbox as embeds. Tiles on the Apps
desktop (positions persisted per scope) and a page block (`/app widget`). A block renders only for
viewers whose scope approves the app; elsewhere a placeholder ("not approved here"), so a shared or
public page never makes visitors' browsers hit a private address.

### 9. Web build (limited, says so)
Same desktop, clusters, approvals, widgets, drop of links/.url/.webloc. Apps = iframes; sites that
refuse framing → "Open in a new tab"; no background-first; private-address health advisory.

## Performance budget (acceptance, measured not claimed)

| Interaction | Budget p95 | Mechanism |
|---|---|---|
| Open Apps desktop | ≤ 20 ms to grid paint | prefetched chunk, virtualized grid |
| Launch/switch warm app | ≤ 20 ms to visible | attach hidden view + setBounds (spike decides vs snapshot-first) |
| Open frozen/discarded app | ≤ 20 ms to snapshot | snapshot `<img>` in slot, live view swaps in |
| Drag over / drop | ≤ 20 ms highlight / card | CSS highlight, synchronous pure parse |
| Approve / deny / add widget | ≤ 20 ms optimistic | server confirm async |
| Health update | off the interaction path | background scheduler |

Measured with `@osionos/perf-probe` spans + Playwright/CDP traces (web) and an Electron harness
timing IPC-to-first-paint (desktop), packaged builds on Linux and the Mac. Data-path ops (approval
lookup, LRU touch, heap reschedule, parse) benched in µs in `tests/bench/`.

## Delivery — vertical slices (each shippable, each released and installed on the Mac)

- **S0 Ruling + spikes (no product code).** Commit this design as `docs/superpowers/specs/2026-12-15-apps-os-design.md`.
  Prototype (throwaway worktree on /mnt/storage): Electron 44 hidden-view show latency, memory per
  warm view, freeze/resume, Local Network Access in a custom partition, `session.fetch` probe timings —
  Linux + Mac, numbers with commands. Then `/devil:deal` → conditions (prefix AO). Mandatory per
  `rules/risk.md` (untrusted input, new access model, public surface). Done when numbers + ruling exist.
- **S1 Addresses + health.** Record v2 + `appEndpoints.ts`; desktop `desktop-app-health.js` + pure
  `native/healthSchedule.mjs`; bridge public probe (after U2); App info panel; ASAP Local marketplace
  routes in `native/localApi.mjs` (file-backed, listed in `localFilesRoutes.json`).
- **S2 Apps desktop + background-first host.** Slot-library extraction; `desktop-app-host.js` + `apps:*`
  preload channels behind `senderAllowed`; tab kind `app` + `widgets/app-pane`; Home variant `apps`;
  launcher entries. Gate: the 20 ms table green on Linux + Mac.
- **S3 Drag to add.** Parser + drop zones + autofill; packaged Mac drag smoke (check the Mac is unlocked first).
- **S4 Scopes + approvals.** `models/osionos-app-approvals-migration.sql`, `scripts/bridge-app-approvals.mjs`
  (glob naming + `deploy/bridge-fly/Dockerfile` list), workspace Settings queue, three clusters.
- **S5 Widgets.** Desktop tiles + page block, scope placeholder.
- **S6 Public publishing with review.** Submissions into the existing `widgets/admin-space` ModerationQueue (ADR 0087 RL22).

Not planned (named so nobody builds them by accident): native programs; streaming native windows;
a per-network relay agent (approach B); intercepting web notifications (needs a preload → own ruling);
accepting invalid certificates.

Each slice: `feat/…` branch from develop, TDD, osionos `npm run test:quality` + canvas/bridge/e2e,
electron unit tests (TMPDIR on /mnt/storage), ASAP Local release + Mac install, conventional commits
without trailers.

## Execution model — the work runs on qwen, codex and agy (owner, 2026-12-15)

My part: unit contracts, devil rulings (the only Claude subagent, because it is a ruling), gates,
diff review, on-screen checks on Linux + the Mac, releases. Code is written by the CLIs.

- Per unit: `~/.claude/tools/osionos/cli-wt.sh TASK` (own worktree + submodules) → contract
  `/mnt/storage/dlesieur/research/cli-units/TASK.md` on top of `COMMON*.md` → `cli-unit.sh CLI TASK`
  → `cli-gate.sh` / `land-gates.sh` → `cli-land.sh`. Review findings go back to the same CLI as a
  fix brief, not hand-fixed. Independent units run at the same time, one worktree each.
- Routing:
  - **agy** = units that must run and measure: the S0 spikes (view show latency, memory per view,
    freeze/resume, LNA, probe timings), the S2 20 ms measurement, packaged Linux/Mac smokes
    (`COMMON-spike.md`, `COMMON-measure.md`, `COMMON-probe.md`).
  - **codex** = multi-file reasoning units: `desktop-app-host.js`, health probe + scheduler, the
    slot-library extraction, tab kind `app`, bridge approvals module + migration. On a usage-limit
    error the unit moves to agy at once.
  - **qwen** = small, fully specified edits: `appMeta.ts` keys + `appEndpoints.ts`, the drop-parser
    format table, `localApi.mjs` marketplace routes, the Home variant, marketplace cluster UI. qwen
    cannot run gates; I run fmt/lint/tests after it.
- Parallel lanes, for example S1: qwen `appEndpoints` ∥ codex scheduler ∥ agy probe-timing spike.

## UI/UX direction — Liquid Glass + Apple mindset

- Every UI unit's contract applies the `ui-ux-pro-max` and `apple-ux` skills (states: empty, loading,
  checking, down, pending, refused; spring motion; quiet chrome; keyboard and screen-reader paths).
  `design-review` runs on each result.
- Look: the Liquid Glass library's own components (inspiration https://liquidglass.onemorethink.dev,
  fork `/mnt/storage/dlesieur/ext/liquid-glass/src/components/liquid-glass/`), ported, not imitated:
  cluster switch → `glass-tabs`; search apps → `glass-search`; dock/toolbar → `glass-button-group`
  over `glass-card`; App info → `glass-popover`/`glass-dialog` with `glass-badge` per health stage;
  drop card + widget frames → `glass-card`; approve/deny → `glass-button-group`; remove-and-delete-
  logins → `glass-slide-to-confirm`; "wants attention" → `glass-toast`.
- Engine traps are binding (measured 2026-12-14): probe the `[data-glass-ready]` count (no paint on
  a host with a background-image); `optics={{ cursorLight: false }}`, `swell={false}`, `pull={false}`
  on dense grids. With the cursor light on, every glass view redraws on any mouse move, which breaks
  the 20 ms budget, so app tiles stay flat and glass goes on chrome. Focus is drawn as an `outline`;
  labels stay ≥ 4.5:1 (patch P6). Perf tests hold a click 80 ms. One devil ruling per glass unit
  (files-frame bundle ban, contrast model, perf gate).
- Glass over a live app: a native view paints above the DOM, so an open popover/toast hides the view
  (slot occlusion). The slot then shows the app's `capturePage` snapshot, which also gives the
  glass something to refract.

## Verification

- Unit: `npm run test:canvas -- tests/canvas/app-endpoints.test.ts` (and approvals, drop parser);
  electron `node --test --test-reporter=tap test/app-host.test.js test/health-schedule.test.js`;
  bridge `npm run test:bridge -- tests/bridge/bridge-app-approvals.test.mjs` with a denial matrix
  (non-member, viewer, member request pending, changed address → pending, personal app invisible in workspace).
- Bench: `npm run test:bench -- tests/bench/apps-os.bench.ts` (10k apps: approval lookup, heap
  reschedule, LRU touch in µs).
- e2e (web): Apps desktop opens, link drop creates a card, iframe fallback, admin approve flow.
- Desktop end-to-end on the packaged app (Linux isolated look + the Mac): add a LAN app by dropping a
  URL → health shows DNS/TCP/TLS/HTTP stages with IPv4/IPv6 → launch → background then shown in
  ≤ 20 ms → switch apps ≤ 20 ms → remove deletes its partition after confirm; terminal unchanged.

## Amendment 1 — facts at origin/develop (2026-12-15, before the ruling)

The plan was explored on a checkout 334 commits behind origin/develop (groot `26945989f`, osionos
`e5d3f26bc`). Corrections, each read with `git show origin/develop:<path>`:

- The web tab **is built** (ADR 0111, plus 0112/0117 previews): `apps/osionos-electron/desktop-browser.js`
  (registry, `MAX_LIVE = 3` live views per WM2/WM5 at ~250 MB each, `IDLE_MS` 5 min idle close),
  `desktop-browser-view.js` (guards on one view), `desktop-browser-partition.js` (`openPartition`:
  deny-all handlers + private-request filter on the fixed `persist:osionos-browser`),
  `desktop-browser-network.js` (the one own-network judge, BM1/BM2), `desktop-browser-url.js`
  (`isBrowsableUrl`), `desktop-view-bounds.js` (rect → bounds, shared with the terminal).
  App side: `src/shared/lib/dom/nativeViewSlot.ts` (the slot library §4 meant to extract **exists**),
  `src/shared/lib/webTab/{browserBackend,webBackend,privateAddress}.ts`, `src/widgets/browser-pane/`.
- Measured for ADR 0111 (2026-12-14): 110–230 MB RSS per real page, hidden views free nothing; a public
  page in a partition reaches loopback/LAN whatever the permission handler, blocked only by the
  `session.resolveHost` filter — the S0 spike does not re-measure these.
- ASAP Local still serves no `/api/marketplace/*` route on origin/develop.

Design consequences:
- §3 AppHost is **the web tab's registry generalised**, not new code beside it: reuse
  `desktop-browser-view.js` guards, the own-network judge and `isBrowsableUrl`; `openPartition` takes the
  partition name (per (scope, app)). Background-first and the warm-pool size must be ruled against the
  WM2/WM5 ceiling of 3 live views; a frozen or discarded app keeps its snapshot.
- §4 is done; the app pane reuses `nativeViewSlot.ts` and the `browserBackend` seam.
- A public catalogue app is a "public page" for BM1: it never reaches the owner's network. A private app
  (user- or workspace-added, private address) is reached **because** the owner or their admin named it;
  how that exception sits beside BM1 is for the ruling.
- Every unit branches from origin/develop, never from a stale local checkout.

## Amendment 2 — S0 spike, measured 2026-12-15 (agy unit `apps-os-spike`)

Electron 44.8.0, sandbox on. Harness, raw jsonl and summary:
`/mnt/storage/dlesieur/wt/cli-apps-os-spike/{harness,results}` (contract
`/mnt/storage/dlesieur/research/cli-units/apps-os-spike.md`). Mac = arm64 macOS 27.2.1 real display; Linux =
xvfb software compositing (no GPU, no vsync: NOT display latency). "Show" = main's call → the page's first
`requestAnimationFrame` after it (Caveat: a frame produced, not yet scanned out; add up to one vsync).

| Measure (p95, n=30) | Mac | Linux xvfb |
|---|---|---|
| hidden view kept attached, `setVisible(false→true)`, default throttling | **1.29 ms** | 34.18 ms |
| never-attached view → `addChildView` + `setBounds` | 35.57 ms | 82.54 ms |
| off-window bounds → on-window | 35.67 ms | 63.01 ms |
| frozen (`Page.setWebLifecycleState`), attached, resume + show | **4.41 ms** | 55.38 ms |
| pre-captured snapshot `<img>.decode()` → paint | **15.76 ms** | 19.97 ms |
| capture + JPEG encode at click time | 34.26 ms | 32.44 ms |
| probe, LAN / loopback, every stage | ≤ 0.71 ms | ≤ 1.52 ms |
| probe, example.com: DNS / TCP / TLS / `session.fetch` headers | 1.98 / 53.42 / 68.69 / 71.39 ms | 0.67 / 5.43 / 14.63 / 21.52 ms |

Freeze stops a page's timers (1 tick in 3 s vs ~30) and works on an unattached view (5/5 both OSes).

Design consequences:
- Warm apps stay **attached and hidden** (`setVisible(false)`); never-attached and off-window strategies fail
  20 ms. Idle warm apps are **frozen**, not detached (resume fits). A discarded app shows a snapshot
  **captured at hide/evict time** (capture at click time fails 20 ms; JPEG is ~540 KB on Retina).
- Health probes are always off the interaction path (remote TLS + fetch ≈ 70 ms on the Mac).
- Open measurements (UNKNOWN = FAIL until measured): Linux on a real GPU display; Mac after 60 s hidden
  (the Mac locked mid-run); a heavy SPA instead of the synthetic 5 000-node page.

## Amendment 3 — S1 as built (2026-12-16)

The ruling and what S1 shipped, measured and left open are in `docs/adr/0119-apps-open-as-warm-hidden-views-in-their-own-partitions-with-no-boot-prewarm-and-a-consent-gate-before-a-private-address-is-reached.md` (section "As built"). Two points differ from §5 above: probes go through `session.resolveHost` and `session.fetch` on in-memory sessions, not `dns.lookup` and `net.connect` (AO17), so there is no separate TCP stage; and nothing is probed until the owner opens, adds or re-addresses an app in the current run (AO24), so there is no slow sweep.
