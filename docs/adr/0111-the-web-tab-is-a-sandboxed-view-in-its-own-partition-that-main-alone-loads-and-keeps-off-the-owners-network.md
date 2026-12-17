# 0111. The web tab is a sandboxed view in its own partition, loaded by main alone, and a public page in it cannot reach the owner's machine or network

- Status: accepted (2026-12-14). devil: PROCEED-WITH-CONDITIONS SB1–SB27 (2026-11-20, `DRAFT-simple-browser-ruling.md`) and BD1–BD17 (2026-12-14, the delta). Adds BM1–BM4 from the spike.
- Amended by 0112 (2026-12-14): BD2, BD3, BD4 (the partition now has one handler, `asap-preview`, still no `app` handler), BD14, BM1, WM1 and the subframe rule, for local .html/.pdf previews.
- Amended by 0129 (2026-12-17): BD15 admits one download, the save the owner chooses in the page menu; the page menu itself.
- Date: 2026-12-14
- Deciders: devil (ruling); owner of apps/osionos-electron and of the osionos launcher (live with it).
- Design: `docs/superpowers/specs/2026-11-20-simple-browser-design.md`, section "Delta 2026-12-14".

## Context

- The owner wants the top search bar to be the one entry point to information: a typed address or IP opens inside the app, any other text opens a search engine's own results page inside the app, on Windows, Linux and macOS. It is not a browser replacement.
- The browser tab was designed and ruled on 2026-11-20 and never built. Three things changed since: the installed product is the FILES edition (ASAP Local), macOS is a target, and the terminal already runs as a main-process `WebContentsView` laid over a placeholder (ADR 0097).
- The global `web-contents-created` guard lets any local contents navigate to `app://osionos` and open a machine window (`apps/osionos-electron/main.js:110-133`). A new view inherits that unless it sets its own handlers.
- No permission, download or certificate handler exists in the desktop app (`rg 'setPermission|will-download|certificate-error' apps/osionos-electron/*.js` → 0 hits).
- Measured 2026-12-14 on Electron 44.8.0 (Chromium 152.0.7977.167), sandbox on, Linux x64 and macOS arm64, same result on both. Spike and raw results: `/mnt/storage/dlesieur/scratch/browser-spike/` (`main.js`, `linux-*.json`, `mac-*.json`).

| # | Question | Result |
| --- | --- | --- |
| U1 | Do `will-navigate` / `will-frame-navigate` fire for a main-initiated `loadURL`? | No. Only `did-start-navigation` and `did-navigate`. |
| A1 | Does a page in a view with no preload see `osionosDesktop`, `require` or `process`? | No, all `undefined`. |
| U3 | A 302 to `file:` | Refused by Chromium (`ERR_UNSAFE_REDIRECT`). |
| U3 | A 302 to `app:`, and a direct `app:` load, in the partition | Not served (`ERR_FAILED`). `will-redirect` fires. The scheme is offered to the operating system's handler through the `openExternal` permission. |
| U2 | A public https page fetching `http://127.0.0.1:<port>` | **Reaches the server**, with or without a deny-all permission handler. |
| U2 | A public http page fetching a LAN address or a public name that resolves to loopback | **Reaches the server.** |
| U2 | Same, with `--enable-features=LocalNetworkAccessChecks` | Still reaches the server; no `local-network` or `loopback-network` permission is asked. |
| U2 | Same, with a `webRequest.onBeforeRequest` filter on host literals | Literals blocked; the public name that resolves to loopback still reaches the server. |
| U2 | Same, with a filter that resolves the target through `session.resolveHost` first | All four blocked; the server sees no request. |
| U4 | A public page setting `location.href` to a loopback address | Navigates; `will-navigate` fires in main first. |

Memory, measured 2026-12-14 on Linux (same Electron, `/mnt/storage/dlesieur/scratch/browser-spike/mem/`; resident size summed over processes, which counts shared pages more than once, so read the differences):

| Step | Processes | Total |
| --- | --- | --- |
| empty window | 4 | 456 MB |
| partition created, no view | 4 | 457 MB |
| + example.com | 5 | 569 MB |
| + a DuckDuckGo results page | 6 | 783 MB |
| + a Wikipedia article | 7 | 954 MB |
| + a GitHub repository page | 8 | 1183 MB |
| three of the four hidden, 8 s later | 8 | 1173 MB |
| all four closed | 4 | 505 MB |

A page costs 110 to 230 MB, hiding a view frees nothing, closing it frees all but about 50 MB.

The built modules, run in real Electron 44.8.0 against live sites on 2026-12-14 (`/mnt/storage/dlesieur/scratch/browser-spike/real/`, `linux.json`, `mac.json`): 23 of 23 checks pass on Linux, 22 of 23 on macOS. Memory with the real modules: Linux 402 MB → 505 MB with one simple page → 428 MB after closing, 4 processes before and after; macOS 366 → 473 → 433 MB.

The macOS failure is a leftover process, not a view. A page that calls `navigator.mediaDevices.enumerateDevices()` or `getUserMedia` makes Chromium start its "Audio Service" (38 MB) and "Video Capture" (52 MB) helpers although the permission is refused, and on macOS they are still running 45 s after every web tab is closed. Without such a call the process list returns to what it was. A forced `Permissions-Policy: camera=(), microphone=()` response header does not stop them starting (measured). On Linux they do not stay.

Not measured: Windows (no machine here; BM4).

## Decision

A web tab is a `WebContentsView` in `persist:osionos-browser`, sandboxed, with no preload, created by the main process when the app's page asks for it by tab id. It exists in the two hardened editions with no remote profile, and only when the Chromium sandbox is on.

Main is the only thing that loads a URL into it, through one `load()` that checks the URL first. The view sets its own window-open and navigation handlers, so the app-wide allowances never apply to it. The partition denies every permission (which also refuses handing a scheme to the operating system), refuses certificate errors and refuses downloads.

Electron does not keep a public page away from loopback or the LAN, so the partition does it: a request from a public page to a private or loopback address is cancelled, with the address resolved through the session before the decision. An address the owner typed is not a "request from a public page": the owner may open their router.

A web search is a URL built from an https template and loaded like any other address. Nothing goes through the bridge.

The detached window of the first design is dropped.

## Alternatives considered

- **iframe in the desktop**: blank on every site that refuses framing, which includes every search engine. Kept only as the web build's limited fallback.
- **`<webview>`**: denied on purpose (`main.js`, `will-attach-webview`).
- **Chromium's own Local Network Access check**: measured, not enforced in Electron 44.8.0 with or without the feature flag.
- **A filter on host literals only**: measured, misses a public name that resolves to loopback.
- **A search API or a proxy on the bridge**: a key, a cost, a privacy promise and server-side fetching of arbitrary pages (`.out-of-scope/bridge-fetch-of-private-addresses.md`). The engine's own page needs none of them.
- **Loading a restored tab at start**: fires a request, possibly a state-changing one, on every launch without the owner asking (BD14).

## Consequences

Conditions (acceptance criteria). P = `node --test` without electron, R = renderer unit test, S = packaged smoke per OS, M = measured once and recorded.

From the 2026-11-20 ruling, as far as its text is on disk: SB1 (off under `no-sandbox`), SB3–SB6 (one http(s) gate before every load; never `app:`; machine window unreachable; `app://` unresolvable in the partition), SB8 (deny-all permissions), SB13 (the reload shortcut targets the main window), SB14 (public → private blocked, measured), SB15 (clear-data deletes the partition), SB16 (LAN never through the system proxy), SB17 (no accept path for a bad certificate).

From the delta ruling:

- **BD1 (P)**: the view sets its own `setWindowOpenHandler`: deny, or load in the same view through BD3. Never a machine window.
- **BD2 (P+S)**: the view has its own `will-navigate`, `will-frame-navigate` and `will-redirect` handlers; they refuse non-http(s) and every app page.
- **BD3 (P)**: one `load(url)` holds the only `loadURL` on the view and runs the main-side URL check. A source test pins that.
- **BD4 (S)**: the partition has no preload and no `app` handler; a browsed page gets a network error for `app://osionos`, `app://files`, `app://terminal`, and sees no `osionosDesktop`, `ipcRenderer` or `require`.
- **BD5 (S+M)**: in FILES, a browsed page calls the local router's `/v1/health` and three keyed routes without the key; any keyed route answering 2xx blocks FILES.
- **BD6 (P+M)**: off with a remote profile, off under `no-sandbox`; the sandbox state is recorded from the packaged build's arguments on each OS.
- **BD7 (R+P)**: a search template is https, contains `{query}` outside the host, and has no username or password after filling; a private or loopback host is refused as an engine. Main repeats the check.
- **BD8 (R)**: Enter never runs a web search while a local row exists; nothing is sent before the owner picks the row; the row shows the engine's host.
- **BD9 (R)**: a template that changed through sync is not used until the owner has seen its host once.
- **BD10 (P)**: the shared `toViewBounds` takes the minimum size as a parameter; the terminal keeps 120×60 and its 1000 ms key hold; a test pins identical terminal output before and after the extraction.
- **BD11 (P+S)**: a hidden view that calls `focus()` hands the keyboard back to the main page; app chords typed in the view reach the app.
- **BD12 (R)**: occlusion reuses `slotPlacement` / `slotOwnsHit`; no second detector.
- **BD13 (P)**: the view hides when the main page navigates, when its renderer dies and when the window closes.
- **BD14 (R)**: a restored tab shows "Load <host>" and loads on the owner's click.
- **BD15 (P)**: permission, certificate and download handlers are set on the partition, each refusing by default.
- **BD16 (S+M)**: the macOS packaged smoke re-measures SB14 and SB16.
- **BD17 (P)**: at most 6 live views; a seventh turns the least recent into the BD14 placeholder.

From the spike:

- **BM1 (P+S)**: on the partition, a request that is not the main frame is cancelled when its target is private or loopback and the page asking is public or unknown. The target is private when its literal is, or when any address `session.resolveHost` returns for it is. Private means loopback, RFC 1918, 100.64.0.0/10, link-local, unique-local, unspecified, and their IPv4-mapped forms.
- **BM2 (P+S)**: a navigation or redirect of the main frame that a page started is refused when it goes from a public page to a private or loopback address.
- **BM3 (P)**: the permission handler refuses `openExternal`, so no scheme reaches the operating system's handler from a browsed page.
- **BM4 (S)**: the packaged smoke repeats the U2 probes on Windows, Linux and macOS; the tab is not released for an OS whose smoke has not shown them blocked.

From the owner's memory limit (2026-12-14: the app must not become a browser that takes a gigabyte to exist):

- **WM1 (P+S)**: with no web tab open there is no browser view, no browser partition and no extra process. Nothing of the web tab is created at start.
- **WM2 (P)**: at most 3 live views (this tightens BD17's 6). A fourth turns the least recently shown into the BD14 placeholder.
- **WM3 (P)**: a view hidden for 5 minutes is closed and its tab becomes the BD14 placeholder. Caveat: that page loses its scroll position and anything typed into it.
- **WM4 (P)**: closing a web tab closes its view's `webContents`; closing the last one leaves no web page process. Known leftover, measured: on macOS the media helpers above (90 MB together) stay once a page has asked for the device list. Ending them from main would also cut the app's own sound or camera if it started using them meanwhile, so they are left alone; the fact that would change this is a way to tell whose use started the helper.
- **WM5 (S+M)**: the packaged smoke records the app's total resident memory with no web tab, with one simple page open and after closing it. One simple page adds less than 250 MB; after closing, the total is within 100 MB of the start.
- **WM6 (P)**: the partition has the spell checker off, so no dictionary is fetched or held.

From the security review of the built modules (2026-12-14; one high finding, no critical):

- **SR1 (P+S)**: the request filter judges main-frame requests too. A page cannot send the tab, by navigation, form or `window.open`, to a public name that resolves to a private or loopback address. This was the high finding: the first build judged a page-started move by the literal host only. BM2 as worded above was not met until this.
- **SR2 (P)**: one predicate says what the owner's own network is, for the navigation guard and the request filter alike: a private literal or reserved suffix, an address inside one of this machine's own interface prefixes, or a host the owner opened themselves that resolved private. A page's `window.open` or a redirect never adds a host. This keeps a split-horizon or tailnet name usable as a site.
- **SR3 (P)**: a name that does not resolve is refused, never let through, and is reported as a failed lookup, not as a private address.
- **SR4 (P+S)**: each redirect hop is judged from the hop before it; a navigation is judged from the frame that started it; `window.open` is judged from its referrer, and no referrer counts as public.
- **SR5 (P+S)**: the state the app's page receives carries the last committed address only, so the toolbar cannot show an address the page never reached.
- **SR6 (P)**: a response whose connected address is private is withheld when the asking page is not on the owner's network (`details.ip` in `onHeadersReceived`, measured present on Electron 44.8.0). Caveat: the request has already been sent; only the answer is withheld.
- **SR7 (P)**: a site asking for a TLS client certificate is answered with none; a Bluetooth chooser picks nothing; a leave-page prompt cannot hold the tab; repeated script dialogs can be silenced by the owner (`safeDialogs`); WebRTC keeps off the direct UDP path.

Measured after the fixes, in real Electron 44.8.0 on Linux with the review's attacks added (`/mnt/storage/dlesieur/scratch/browser-spike/real/linux2.json`): 32 of 32.

What it does not do: bookmarks, history screen, extensions, password manager, downloads, protected video (no Widevine), a detached window, accepting a bad certificate, search suggestions while typing, the assistant reading the open page. Sign-in to Google may be refused, because Google blocks embedded browsers; "Open in system browser" is the way out.

Residual risk. The filter resolves the name and Chromium then connects, and the two lookups can differ (DNS rebinding with a zero TTL): such a request is sent, and SR6 withholds its answer, so the page can cause a blind request but not read one. TURN over TCP and WebTransport do not pass `webRequest`, so a page can still probe whether a local port is open. A private name the owner opened keeps its standing until the app quits. The search engine sees every query the owner sends it, with the owner's address.

Reverse it by removing the edition gate; the clear-data command then deletes `userData/Partitions/osionos-browser` (SB15).
