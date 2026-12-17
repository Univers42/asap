# 0119. Apps open as warm, hidden views in their own partitions, with no boot prewarm and a consent gate before a workspace's private address is reached

- Status: accepted. devil: PROCEED-WITH-CONDITIONS AO1–AO68 on S0–S6. S1 is built (see As built); S2–S6 are not. Boot prewarm: BLOCK. Publish on text moderation alone: BLOCK. ASAP Local reading the hosted catalogue now: out of scope (below).
- Date: 2026-12-15
- Deciders: devil (ruling); osionos-electron + osionos builder (lives with it)
- Design: `docs/superpowers/specs/2026-12-15-apps-os-design.md`

## Context

- Every web tab shares one cached session (`apps/osionos-electron/desktop-browser.js:108-118`), named by one constant (`desktop-browser-partition.js:8`). `ownsContents` recognises only that session (`desktop-browser.js:288-289`). One partition per app means generalising all three.
- `openPartition` registers the `asap-preview` scheme on the partition it opens (`desktop-browser-partition.js:99-127`). LP7 keeps that scheme on the web-tab partition only.
- A request with no asking frame counts as public (`desktop-browser-partition.js:30-37`). `addOwnerHost` trusts a host until the app quits (`desktop-browser-network.js:54-59`). Neither is a safe base for a per-app private allowance.
- Attached-hidden views already ship: `setVisible(false)` after `addChildView` (`desktop-browser.js:178-184`). LRU eviction lives in `makeRoom` (`:153-158`). Dialogs are safe dialogs, not disabled ones (`:163-165`, BM7).
- ADR 0111 starts with nothing loaded (WM1 :107), keeps at most 3 live views (WM2 :108) and loads on click (BD14 :93). It names "load at start" as a rejected alternative (:70).
- The bridge's address check is literal-only (`apps/osionos/app/scripts/bridge-custom-app-rules.mjs:14-17`). It refuses loopback and `.local` (`:99-125`), returns 403 on publish (`:176-177`) and resets a private address (RL23, `:189-191`).
- The marketplace list has no workspace filter (`scripts/bridge-api.mjs:3266-3279`). Publishing runs text moderation only (`:3354`). The moderation queue returns `{reports, held}` and has no review row (`moderationClient.ts:81-84`).
- The web build reports frame-src violations but does not enforce them (`nginx.conf:9`). `desktop-guards.test.js:182,209` pins frame-src.
- Spike, p95, Mac, to rAF:
  - `setVisible` show: 1.29 ms.
  - Frozen resume: 4.41 ms.
  - Unattached: 35.57 ms. Offscreen: 35.67 ms.
  - `backgroundThrottling: false`: 22.62 ms.
  - Snapshot captured at click: 34.26 ms total, of which decode and paint take 15.76 ms.
  - Remote fetch: 71.39 ms. LAN fetch: 0.24 ms.
  - Linux under xvfb (software render): 34.18 ms after 1 s hidden and 50.25 ms after 60 s hidden. No Linux row fits 20 ms.
- Unknown when this was written:
  - Real-GPU Linux.
  - Mac after 60 s and 5 min hidden (the Mac was locked).
  - Timing to presentation rather than to rAF.
  - A heavy SPA.
  - M2 memory with 3 warm views.
  - Whether `capturePage` returns a current image for a hidden, frozen or never-attached view (the spike captured only a visible one, harness `main.js:540-549`).
  - Whether `session.fetch` passes through the partition's `webRequest` hooks.
  - Local Network Access in app partitions.
  - The Mac Local Network prompt (no `NSLocalNetworkUsageDescription` ships).
  - Dialogs and focus from a hidden view.
  - U4 (RL ruling) is absent.

  Each is a condition below, not an assumption.

## Decision

Approach A stands, built in slices S0–S6:
- Each app gets its own `persist:app:<id>` partition, validated by name.
- A warm app is an attached view hidden with `setVisible(false)`, under default throttling. After 60 s it is frozen. After 5 min it is discarded.
- One pool of 3 live views is shared with web tabs. The shown view is never evicted.
- A snapshot is taken at hide time and never awaited at click. If it is not decoded yet, a placeholder shows instead.
- Prewarm happens on hover only, never at boot.
- A private, loopback or tailnet target is reached only through an endpoint-pinned predicate. That means exact origins, checked against both the asker and the top frame, re-resolved on every load, with no `ownerHosts` and no `asap-preview`.
- S1–S3 are userspace-only. Workspace apps arrive in S4. The bridge filters list, detail and launch by membership and approval before any DNS lookup.
- A device sends nothing to a workspace-named private endpoint before that member's own first open there. That covers prewarm, probes, widget renders and `healthPath` requests.
- S6 publishes only through a platform-admin review row.
- The 20 ms bar is a ship gate, not a spike result. It must hold to presentation on the packaged Mac (after 60 s and 5 min hidden) and on real-GPU Linux. If it fails there, the strategy is re-ruled, not shipped.

## Alternatives considered

- **Unattached or offscreen warm views**: 35.57 ms and 35.67 ms p95 on Mac. Both miss 20 ms before the app paints anything.
- **`backgroundThrottling: false`**: 22.62 ms p95, still over 20 ms. It also keeps every hidden app burning CPU and battery.
- **Boot prewarm**: breaks WM1 and BD14, revives ADR 0111:70, and makes every member's machine contact a workspace's private addresses at launch.
- **One shared partition for all apps**: one app's cookies and storage become readable by every other app. Removal cannot clear a single app. LP7's `asap-preview` boundary is lost.
- **Capture the snapshot at click**: 34.26 ms p95, so the placeholder itself breaks the 20 ms bar.
- **Reuse the moderation queue as review**: `{reports, held}` carries no reviewer, decision or self-review guard. RL22 needs a real review.
- **Probe with `dns.lookup` + `net.connect` from main**: skips the partition's `webRequest` filter and `details.ip`. It is a second, unguarded network path.

## Consequences

Conditions AO1–AO68 (in the session's ruling) are the acceptance criteria. Highlights:

- AO24: no boot prewarm. At launch and on opening the Apps desktop there are zero app views, zero `persist:app:*` sessions and zero app requests.
- AO19, AO55: consent gate. A device sends no prewarm, probe, widget render or `healthPath` request to a workspace-named private endpoint before the member's own first open on that device. An address change clears consent (AO52).
- AO32, AO33: `openPartition(name)` gives app partitions no `asap-preview`, and `ownsContents` becomes a set. The endpoint-pinned predicate replaces `isOwnNetwork` for app views: exact origins, asker and top frame, re-resolve on every load, cross-private redirects refused, no `ownerHosts`.
- AO27–AO30: the warm view is attached-hidden with default throttling. The idle ladder is 60 s grace, then freeze, then discard at 5 min. One pool of 3 is shared with web tabs. The snapshot is never awaited, at most 3 are kept decoded, and otherwise a placeholder shows.
- AO2–AO4, AO7, AO40: the 20 ms table is measured to presentation:
  - on the packaged Mac after 60 s and 5 min hidden, unfrozen and frozen;
  - on Linux on the RX 6600, not xvfb.

  `capturePage` must be proven on hidden, frozen and never-attached views before snapshots ship. Each run is n ≥ 30 and must reach p95 ≤ 20 ms.
- AO6: the pool stays at 3 until M2 memory is measured.
- AO8, AO17: probes run in one in-memory probe session (`session.resolveHost`, `session.fetch` with credentials omitted and manual redirects), never bare `dns.lookup` or `net.connect`. A 302 to a private address is refused. `healthPath` is a path only (AO18).
- AO13, AO50–AO51: S1–S3 are userspace-only until S4. Permissions are tested as a role × state × action matrix. The bridge filters list, detail and launch by membership and approval before DNS.
- AO15: loopback and `.local` are userspace-only, and ASAP's own ports are refused.
- AO39: removing an app clears its partition.
- AO58–AO63: widgets keep the RL9 sandbox, frame-src is unchanged, and shared pages get a placeholder. The web build reaches public https only, and cookies are not bridged.
- AO64–AO65: S6 needs an `osionos_app_reviews` table with a server-side reviewer and no self-review. A publish that passes text moderation without an approved review row stays non-public.

Out of scope:

- **ASAP Local reading the hosted public catalogue now** (AO23). The fact that would change this: the hosted bridge offers an anonymous, cacheable, read-only catalogue endpoint, and ASAP Local adds an opt-in toggle for it.
- **Boot prewarm.** The fact that would change this: WM1, BD14 and ADR 0111:70 are re-ruled with a measured case where hover prewarm plus the warm pool misses 20 ms on a real first open. Even then, a workspace's private apps are never prewarmed before consent.
- **Publish on text moderation alone.** It does not lift under RL22.

## As built: S1, addresses and health (2026-12-16)

What exists on develop (app: osionos 41c1c9ae9, 23e625bd9, cf046d3ff, 1a60ebd93, b6d6e5908; desktop: asap cef2d0ef3, 63505b9f9, 17f2939af, be4e7f9ef):

- An app carries ordered endpoints, each classed loopback, lan, tailnet, public or named. One write policy (`customAppWrite` in the app's `scripts/bridge-custom-app-rules.mjs`) serves the bridge and ASAP Local. Its limits sit in one table, `APP_ADDRESS_LIMITS` (AO14, AO15, AO16, AO18).
- ASAP Local keeps the owner's apps in a file and serves the marketplace routes for userspace only (`native/localApps.mjs`, AO13, AO23). The cap is 500 apps: at 5 000 a list costs 29.60 ms p95 and a create 22.43 ms, over the 20 ms bar (`test/bench/local-apps-bench.mjs`).
- Health runs in main on one timer (`native/healthSchedule.mjs`, limits in `HEALTH_LIMITS`, AO21) behind a consent store (`native/probeConsent.mjs`, AO19).
- One check is `native/appProbe.mjs`: resolve, compare the class before anything is sent, request, compare the address Chromium connected to. The session is `desktop-app-health.js`: in memory, deny-all permissions, and an `onBeforeRequest` that cancels every URL not being asked at that moment (AO17).
- The app's row in the marketplace panel shows one word per app and offers a check (`appHealth.ts` in the app).

Measured, Electron 44.8.0, Linux and macOS:

- A main-process `session.fetch` passes the session's `onBeforeRequest` and `onHeadersReceived`, with `details.ip` (AO8). This closes the "whether `session.fetch` passes through the partition's `webRequest` hooks" unknown above.
- With `redirect: 'manual'`, a 302 rejects with "Redirect was cancelled" and its target gets 0 requests. The status is read from `onHeadersReceived`.
- `test/smoke/app-health-smoke.cjs` runs the probe against a real session and local servers: 13 of 13 on Linux under xvfb.
- A security review of the probe found no critical or high defect. Its findings are fixed in be4e7f9ef and 17f2939af: a private address never goes through a proxy (two sessions, one set direct), an answer that names no address is trusted for a public address only, a late answer is not pinned to a moved address, a check that ran out of time counts as a miss, and one address is asked at most once per interval however many apps name it.

Stricter than ruled:

- AO24 is applied to every address, public ones included. Nothing is checked until the owner opens, adds or re-addresses an app in the current run, and then only that app.
- A named address pins the class it first resolved to on this device. A later check that resolves to another class reads "address changed" and sends nothing.

What this gets wrong:

- The pin is trust on first use: a name already pointed elsewhere before the first check is not detected.
- The name is resolved for the comparison and Chromium resolves it again to connect. An answer that changes in between gets one request out, then reads "address changed" from the connected address.
- A name served by split-horizon DNS reads "address changed" on the other network. The owner has no way to accept the new class short of re-entering the address; the App info panel owes that action.
- An app nobody opened since launch shows no health, even if it answered yesterday.
- Where only the proxy can resolve outside names, a public app reads "unresolved": nothing is sent to a name this device could not class first.
- The direct session is unverified against a real proxy; the tests use a fake one.
- N apps on one address are each checked every N intervals.

Not built in S1:

- The bridge's public probe (AO22): it waits on U4.
- The App info panel (resolved addresses, certificate, latency per stage).
- AO20's capture test over the renderer. The page-side store has no request and no storage, which is checked by reading it, not by capturing traffic.
- AO11: the Mac Local Network prompt is unmeasured. No LAN app has been checked from a packaged Mac build.

Reverse it by removing the Apps host gate, which returns apps to plain web tabs on the shared partition. Removing each app clears its partition (AO39), and the approvals migration has its rollback (AO47).

## As built: S5, widgets on the Apps desktop, and what a framed page may open (2026-12-16)

What exists on develop (app: osionos fc2c8053e, 77a36e0f2, 1748a7d9d, 6dca86841; desktop: this commit and the two before it):

- A custom app can carry one widget: a path on its own address and a size in tiles. The bridge and ASAP Local refuse a widget on the app's own site at save time (`scripts/bridge-app-widget-rules.mjs` in the app, AO58). The Apps desktop draws a Widgets shelf; a widget is framed only when its address is https, on another site and public, loads when it comes near the screen, four at a time (AO61), and is otherwise a card that offers "Open as app" (AO59, AO62).
- A widget runs in the app's own session, so `desktop-widget-frames.js` filters what its frames ask (AO60): a frame born with the widget name under the top frame, every frame inside it, and the workers of every origin those frames went to. A private target is cancelled before the request; an answer that came from a private address is withheld. The server's window gets the same guard (AO77).
- The page is told it may frame widgets (`--osionos-widget-frames`) only where web security is on (AO76). In the `local` edition a widget is a card.
- What a framed page may open is `desktop-navigation-guards.js` (AO69 to AO72): a machine window, or a private address in the system browser, only for a URL the top frame named over IPC just before. A window not opened by the top frame is closed and treated as a widget's until it is gone (AO70).
- The app's scheme answers 403 to any request not issued by `app://osionos`, `app://files` or `app://terminal` (`isForeignInitiator`, AO73 as amended).

Measured, Electron 44.8.0, Linux under xvfb:

- Before these commits, with the first guard on: a widget's `window.open` of `http://127.0.0.1:<port>/?node=x` and its `<form method=POST target=_blank>` both reached the private server, and its no-cors POST, image and nested frame reached the `app://` handler, with or without `corsEnabled`. With web security off it read the relay's answer. A link embed could do the first of these before widgets existed.
- `request.initiatorOrigin` reaches `protocol.handle`: `app://osionos` for the app's own fetch, the framed page's origin for its fetch, POST, image, frame, worker, redirect target and history traversal, absent for the browser-started load.
- A worker's request to a scheme served by `protocol.handle` is offered to no `webRequest` hook, whatever the URL filter. A hook on every URL also cost each of the app's own requests about 0.06 ms (0.08 to 0.14 ms each in a burst of 3 000, six alternating rounds). The hook therefore keeps the network's URLs, and the scheme's own rule is the line for `app://`.
- `onHeadersReceived` carries `details.ip` for a renderer's request too: the answer filter withholds an answer from 127.0.0.2 reached under a name the judge called public. The request itself went out.
- From an https widget, a name that the judge calls public and that resolves to 127.0.0.1 gets no request line: plain asks are refused as mixed content, https and wss die in the TLS handshake (9 connections, 0 requests; `test/smoke/widget-rebinding-smoke.cjs`, 3 of 3).
- The guard's hooks outlive their window. Reading the closed window threw inside the hook and stopped the main process on its error box; a request is now judged with no top frame, and nothing in the hook may throw.
- `test/smoke/widget-frames-smoke.cjs`: 24 of 24. One mutant per mechanism fails its own line: the top frame's word (the system-browser line), the word and the closing of stray windows (the window lines), those two and the opener rule (the private server is reached), the scheme's rule (three lines), the answer filter (one line). With the word alone removed, no widget-opened window reached the private server: closing it lands before its first request, with or without an opener.

Not here:

- The private-address exception after consent, the `/app widget` page block, and widgets of workspace and public apps (asap#282).
- WebRTC and WebTransport from a widget: they pass no request hook.
- A private server that speaks https with a certificate the system trusts for a rebound name.
- asap#287: the scheme rule narrows what `corsEnabled` exposes to a framed page; the issue closes with its own FULL and LOCAL smoke.

## As built: S5c, a page's embed is held as a widget is (2026-12-16)

Why: the filter above knew a frame by its name, and only a widget's tile carried it. A page's embed block frames any https page the same way (`frame-src https:`), and block JSON is writable by any collaborator and by imported markdown. The smoke itself said so: "a frame that is not a widget keeps its request". Ruling apps-os S5c, AO83 to AO96.

What changed:

- One name, written once in the app (`src/shared/lib/embed/foreignFrame.ts`), on the embed block's frame, the widget's tile and the database kit's embed; a desktop test holds it equal to `WIDGET_FRAME_NAME` (AO83).
- The database kit had a second embed that framed any URL, unnamed, and an attachment preview that framed a typed link with no sandbox. The kit now frames a known player's own host only, under the name the host app gives it, and nothing where the host gives none; a linked file is never framed; a typed link is http(s) or refused (AO89, AO90).
- In the desktop app the page holds back, before asking, any embed, player, media file, picture or icon whose host as written is this machine, the owner's network or a tailnet: a card that says so, with no "embed anyway" (AO87, AO88). An edition that does not filter frames (`local`) frames no embed (AO93).
- An origin on this machine or the owner's network is never remembered by the guard, and never covered past the count (AO92). Before, a page any collaborator writes could name the whiteboard's or the terminal's origin in a nested frame and cut that frame's workers off loopback for the session.

Measured, Electron 44.8.0, Linux under xvfb:

- A frame inserted by script with the name and `loading="lazy"`, below the fold of a hidden window, is created with the name and is marked; it loads once scrolled to.
- One framed page walking its frames through new names fills the 4096 remembered origins in 5 to 14 s (two page strategies, twice each, load average 29). Past the count a worker of a public page in a frame of the app's own loses private targets; an own-network origin does not.
- `widget-frames-smoke.cjs`: 28 of 28. With the embed left unnamed, four lines fail (its private get, post and worker reach the server). With own-network origins remembered again, the line "that frame's worker still reaches this machine" fails.
- The desktop tour's line for a foreign page's no-cors POST to `app://osionos` now reads 403, from the scheme's own rule, where it read 415 from the JSON-only gate behind it.

Gives up: an embed of a private https address (a NAS with a trusted certificate) is a card in the desktop app until a per-origin consent exists, as for a widget (AO60).

Not here:

- A picture, a video or a sound that the page itself loads from a private address outside an embed or a link card: an image block, a cover, a file cell's thumbnail, the kit's media block. The request is a plain GET from the top frame and no frame filter sees it. Filed as asap#295; it needs its own ruling.
- `nas.lan`, `router.home`, `x.corp` and a public name that resolves private read as public where the page decides; for a named frame the guard still judges the resolved address of every request.

## As built: S5d, a page shows the widget of one of your own apps (2026-12-16)

Why: the plan gave widgets two homes, a tile on the Apps desktop and a block in a page. A page is not the desktop: anyone who can edit it writes its blocks, it can be shared or published, and it is read by people who never approved the app. The first plan (draw the widget for any app in the reader's catalogue) was blocked for that reason: being listed is not being approved, and a "live" page includes a shared one. Ruling AO97 to AO108.

What changed:

- `/app widget` makes an embed block whose content is a reference, `osionos-app:<id>` (a canonical lowercase UUID) or the bare scheme while nothing is picked. No address is stored in the page (AO98). The block writes no preview snapshot, and a client that predates it shows the reference as text (AO104).
- A frame is drawn only when both hold on the reader's side: the app is the reader's own (`isOwnApp`: a published row or one that names another owner never is, whatever it says about itself; the same rule now feeds the Apps desktop's widgets) and the page is the reader's own and private (`isOwnPrivatePage`: a page that does not say is not) (AO97, AO99). Everything else is a card that reads "Not approved here" and asks for nothing.
- The picker lists the reader's own widgets only (AO107). The card has no link, no button and no health check: a block someone else placed starts nothing (AO101).
- A page's widgets wait in a line of their own, two at a time, apart from the desktop's (AO100). Every block shares one reading of the app list (AO102).
- The code that draws a widget is a lazy chunk handed in by the signed-in shell through a context. The published-page view never provides it, so that page loads neither the chunk nor the app list (AO103).
- Readers of the block's content keep the reference or refuse it with no request: turn-into offers nothing, a pasted reference is plain text, the app's one preview resolver refuses a non-http(s) address before any request, a page file keeps the block exactly, and so does the bridge's markdown engine (AO105, AO106). The bridge already strips `custom: true` from a row that is not custom (`tests/bridge/bridge-custom-app.test.mjs`, "never turns a plain app custom", AO108).

Measured (app at osionos `fecd514d4`, Chromium, the functional and bridge-stub projects):

- Own app on the reader's own private page: exactly 1 frame, named `osio-widget`, with the widget tile's sandbox and referrer policy and no `allow`; 1 request to the widget's host; 0 links or buttons in the card.
- A published app, an unknown id, a custom row naming another owner and a custom row marked public: 4 cards, 0 requests to any widget host.
- A shared page and a page with no visibility: 0 requests to a widget host and 0 reads of the app list.
- 20 blocks on one page: 1 read of the app list, 2 frames loading at once.
- A published page with three such blocks, one carrying a forged preview: 3 cards, 0 frames, 0 requests to `/api/marketplace/`, 0 requests for the widget code or the forged host.
- Text on the card, the picker and both tile states is at least 4.5:1 after a live switch to every shipped theme (at least 9 texts measured per theme). Caveat: the ground is the stack of background colours under the text; a background picture or a backdrop blur is not in the number.

Gives up:

- A widget in a shared or published page, and a widget of an installed public app or a workspace-approved one. Each needs an approval record the reader's side can check (S4, S6) and its own ruling; until then such a block is a card for everyone but its author, and for its author too once the page is shared.
- Markdown export of the block is words, with no link and no address. The `.omd` page file is the lossless form.
- The app list is read when a block mounts: a widget switched on afterwards shows once the page is opened again. Blocks that mount later (another page) re-read the list once in the background, one request for all of them.

## As built: S7, the programs on this computer (2026-12-16)

Why: the owner asked on 2026-12-16 for the Apps desktop to show the apps installed on the computer, found the way a PATH is searched, with a program added by hand joining that path. Before this the desktop listed web apps only, so a new install showed an empty desktop. This lifts "web apps at an address only" for one shelf. Ruling apps-os S7, AO109 to AO120.

What changed:

- `native/systemAppScan.mjs` lists the system's own folders: `/Applications`, `/System/Applications` and `~/Applications` (bundles by name, one folder down, never inside a bundle) on macOS; the Start Menu's two `Programs` folders (`.lnk`, uninstallers left out) on Windows; and on Linux `XDG_DATA_HOME`, `XDG_DATA_DIRS`, Flatpak's and Snap's `applications` folders. On Linux it reads the desktop entries in those folders, with `Hidden`, `NoDisplay`, `OnlyShowIn` and `NotShowIn` judged against the session's desktop (Electron rewrites `XDG_CURRENT_DESKTOP`; the original is used). A user folder masks the same id below it.
- `native/systemApps.mjs` keeps the owner's path (`system-apps.json`: programs, folders, hidden ids) and a cache (`system-apps-cache.json`: each root's apps and the mtime of every folder read). A list answers from the cache; the mtimes are then checked, and any change rescans every root in order and sends the new list.
- A program is started by its id only (AO109, AO110): `open -a` on macOS; `gio launch` (else `gtk-launch`) on Linux; `explorer.exe` on the shortcut on Windows (WB6 keeps `shell.openPath` out); an added executable is spawned bare. No argument, no shell, and the session's environment without `ELECTRON_*` and `NODE_OPTIONS`.
- Icons are read when a tile first draws: Electron's file icon on macOS and Windows, the icon theme on Linux. Only a PNG (by its magic) or an SVG (by its tag) of at most 256 KiB is used, as a data URL in an `<img>`. A disk cache holds them, keyed by id and source mtime.
- The page (`src/features/marketplace/model/systemApps.ts`, the `On this computer` shelf and the `This computer` sheet) holds ids and names. It adds a program or a folder by asking the desktop to show its own dialog.

Measured (bench `sa-bench.mjs`, the module with no Electron, 2026-12-16):

| | Linux (66 apps, 7 roots) | Mac (82 apps, 3 roots) |
|---|---|---|
| first scan | 65.5 ms | 10.7 ms |
| list from the cache | 0.9 ms | 0.6 ms |
| mtime re-check | 0.4 ms | 0.1 ms |
| every icon, first read | 99 ms (53 found) | needs Electron |
| every icon, cached | 2.5 ms | 2.2 ms |

Memory: the list in main is the cache's size (14 KB on Linux, 9 KB on the Mac). No watcher is held open.

Gives up: a `.desktop` file edited in place (same folder mtime) shows its old name until something else in its folder changes. An app nested deeper than the depth limits (bundles 2, entries and shortcuts 4) is not listed.

Not here:

- Windows Store (UWP) apps. Listing them runs PowerShell (`Get-StartApps`), which AO112 forbids.
- A program added to the path is not added to the OS's own menu: the path is ASAP's.

## As built: S8, the apps as cards of a database (2026-12-17)

Why: the owner asked (2026-12-16, relayed by another session) for the apps to be another view of the database system: clickable cards with properties such as the name, grouped and filtered the way any table of the kit is. Ruling apps-os S8, AO121 to AO132.

What changed (osionos `085212273`, kit `ff2d76a9`):

- A Tiles / Database switch in the Apps header (`appsDesktopLook.ts`, remembered on this device). Tiles stay the default (AO131).
- The rows are computed on this device from the lists the desktop already holds: own apps, the workspace's, installed, public, and the programs of this computer. One row per app, with name, where, address, network, health and maker as title, select and text properties only. A row holds no address to open (`appsDatabaseModel.ts`).
- The database is read-only, locked and owned by the host. It has two gallery views, by shelf and by network, and no table: the kit's table still offers editors on a database that takes no write. It has no automation, button, link, file or picture to load (AO121, AO124, AO125). The kit gets exactly two host adapters: records are read-only, and no foreign URL may load (AO122). It is mounted by the Apps desktop only and is no page block's or picker's source (AO126).
- A card opens through the opener its tile uses (`openApp.ts`), which looks the app up by id at the click (AO127, AO128). Middle-click and Ctrl/Cmd-click open in the background. A program's tile and its card start it by the id the desktop listed. Program rows came in once S7 was on develop (AO130 lifted).
- Health is read from the device's own store and never asked for (AO129). Any number of changes between two frames costs one reload (`readOnlyLiveAdapter.ts`, AO131). The adapter is shared, for the next read-only database.
- Kit fixes found on the way, for every database: a card of a database that takes no write offers no editor (before, the editor opened and dropped what was typed). A locked view's groups fold again, for the reader and the visit only, saved nowhere. A count shown on a group header or on Filter, Sort or Automations is in its accessible name (axe label-content-name-mismatch, WCAG 2.5.3 level A).

Measured (osionos `085212273`, Chromium, functional project, dev build):

- A forged `nds:dbmeta:osionos-apps` entry (unlocked, writable, with a webhook automation and a `cardClick`), a planted `cardClick` and a stored view id: the database stays locked and read-only, a card click opens the app's own address once, and 0 requests go to any app's host. A page block naming the database shows none of the apps.
- Opening the look: 0 apps opened, 0 health checks, 0 requests to any app's host, 0 `img`, `iframe` or `a[href]` in the cards. One click: 1 open and 1 health check. A health change or a fold opens nothing.
- axe WCAG 2.2 AA on the surface: 0 violations. Text on the switch and the cards is at least 4.5:1 after a live switch to every shipped theme (at least 18 texts measured per theme; the caveat is `tests/e2e/support/themeContrast.mjs`).
- Time from a click or a health change to the painted frame, median / worst of 8 (this method reads no lower than 33 ms, one frame at the harness's frame rate):

| apps | show the database look | show the tiles | health redraw |
|---|---|---|---|
| 10 | 33 / 33 ms | 33 / 33 | 33 / 33 |
| 50 | 33 / 43 | 33 / 40 | 33 / 42 |
| 200 | 86 / 147 | 32 / 55 | 33 / 35 |

A first, coarser probe of the same build at 2 000 apps: 2.3 s to show the look and 1.0 s to redraw on a health change.

Gives up:

- The database look is over 20 ms to show at a few hundred apps: the kit's grouped gallery draws every card. It is not the default until a windowed gallery measures 20 ms or less at 200 apps on the release build, Linux and the Mac (AO131).
- No saved view edits (sort, filter, a new view) and no table view. Each needs the view sanitizer and the kit flag the ruling names.
- These numbers come from the dev build. The production harness does not take the bridge stubs, so the release-build numbers AO131 asks for are not measured yet.

