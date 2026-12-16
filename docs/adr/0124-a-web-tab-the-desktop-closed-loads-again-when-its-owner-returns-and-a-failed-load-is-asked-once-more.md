# 0124. A web tab the desktop closed loads again when its owner returns, and a load that died of the network is asked once more

- Status: accepted. Devil verdict PROCEED-WITH-CONDITIONS, 2026-12-16 ("web tab reload"):
  conditions WR-1–WR-16.
- Date: 2026-12-16
- Builds on: 0111 (the web tab), 0119 (apps keep their own 5 minutes)
- Deciders: devil (ruling); osionos owner (request below); builder

## Context

The owner, 2026-12-16: "sometimes internet from the app after a couple of time cut and we need
reload manually .. I need you to repair that".

**The cause is inferred, not confirmed by the owner (WR-13).** Two things in the code match the
words, and nothing else found does:

- A web tab's page lives in its own view. The desktop closed a view hidden for 5 minutes, and the
  least recently shown one when a fourth was opened. Back on the tab, the owner found "This web tab
  is not loaded" and a "Load <host>" button: a page that had "cut" and needed a click.
- A load that failed (no network, a name that did not resolve) stayed on its error until a click.

## Decision

- **Main says why a view went** (`retired: { why: "idle" | "room", wasShown, n }`, asap
  `desktop-browser-tab-state.js`). The app loads the page again by itself only when the tab is
  shown again and main closed it for one of those reasons while it was not shown. It never judges
  from the view's place on screen: a tab merely covered by a menu reports no place (WR-1). One
  close gives one load, so tabs in split panes cannot open each other in a loop (WR-2), and the
  "Load <host>" button stays the way out when main refuses (WR-5).
- **A hidden web tab is kept 15 minutes** (`WEB_IDLE_MS`), an app's view still 5 (0119). Thirty
  were allowed only behind a Mac measurement, which failed (below, WR-8).
- **Main decides whether a failed load may be asked again**: only a GET navigation, and only for a
  list of network error codes (`desktop-browser-retry.js`). The app asks once: when the network
  comes back while the tab is shown, or when the tab is shown again. A form that was sent is never
  sent again by the app (WR-10 to WR-12).

osionos `7de8aba3c`; asap `9abbb43db`, `0cf29114b`, `729e7962f`.

## Measured

- **In the built Linux app** (isolated copy, `webreturn-probe.mjs`, 2026-12-16): a tab closed for
  room while hidden came back loaded on return with one request (server hits 1 → 2, still 2 after
  5 s); a second tab likewise. A page on a name that does not resolve failed with code −105,
  marked retryable; one retry on return, none on a second return, none on an `online` event once
  the one retry was spent; the pane then reads "The page could not be reached."
- **WR-8 on the owner's Mac** (Apple M6, isolated test copy, `webidle-probe.mjs`, 10 minutes, a
  video page, a news front page, a mail sign-in page, all hidden): 31 processes, 3559 MB at the
  peak, one process at 4.43 % of a core. The pass line was 2 % each and 1.5 GB together, so the
  stay is 15 minutes. Caveat: the figure is every renderer helper that appeared with the tabs,
  summed by resident size, so shared memory is counted more than once; the processor line fails on
  its own. A signed-in mailbox was not measured.
- Tests: `tests/canvas/web-tab-return.test.ts` (osionos); `test/browser-tabs.test.js`,
  `browser-view.test.js`, `browser-partition.test.js`, `browser-tabs-network.test.js` (desktop,
  282 pass in the browser suites).

## Consequences

- A page that comes back is loaded anew: its scroll place and anything typed in it are gone, as
  before. What changed is that nobody has to click.
- **Kill criteria (WR-14, WR-15).** A tab that reloads without its owner going back to it, or a
  reload loop between panes: go back to the click. Any report of a form sent twice: turn the retry
  off entirely.
- **Still owed.** The owner is asked one question, with the two placeholders shown, to confirm
  this is what "cut" meant (WR-13). Until then this is a repair of the likeliest cause, not a
  confirmed fix.
- **What this does not do.** It does not keep a page alive forever, it does not retry a load more
  than once, and it does nothing for a site that itself signs the owner out.

## Alternatives rejected

- **Reload whenever the view gets a place again.** A menu or tooltip over a visible, closed tab
  would reload it.
- **Read the error's text to decide a retry.** The text is not a contract; the numeric code is.
