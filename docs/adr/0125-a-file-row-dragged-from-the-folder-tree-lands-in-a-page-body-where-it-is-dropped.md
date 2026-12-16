# 0125. A file row dragged from the folder tree lands in a page body where it is dropped

- Status: accepted. Devil verdict PROCEED-WITH-CONDITIONS, 2026-12-16 ("tree row to page body",
  re-ruled twice): design D″, conditions TD-1–TD-16, gating measurements U-T2, U-T4, U-T6, U-T7, U-T8.
- Date: 2026-12-16
- Builds on: 0098 (the folder tree is a frame of `app://files`), 0118 (no arm gate on the files frame)
- Deciders: devil (ruling); osionos owner (request below); builder

## Context

The owner, 2026-12-16: "we still cannot slide the files from other machines into the body content
to place it wherever we want".

A row of a machine's tree, or of This computer's, lives in a frame of another site (`app://files`).
A drag that starts there gives the page no event at all: measured on the Mac at 0.6.23 (U9), and
again on Linux for this unit (10 `drag` events in the source frame, none over the page; `dragend`
gives the release point only). So the page could neither accept the drop nor show where it would land.

## Decision

**Design D″: the drop target is a transparent frame of the tree's own site.**

- While a trusted row drag is open, `app://files/drop.html` covers the editable page panes. The
  browser delivers its own trusted `dragover` and `drop` there, the one cross-frame delivery it
  allows. The overlay reports a point and a moment. It never reads the drag's data, renders nothing,
  holds no fs key (`DROP_PAGE` is an exact constant in the desktop's subframe guard, asap
  `b8c1870ae`; `isFilesPage` is unchanged), and makes no fs call.
- The page turns the point into its own coordinates (overlay rect, pane zoom), draws its usual
  insertion line and, on the drop, asks the tree frame that started the drag for the content of the
  key it announced. The content is inserted at that line as one undo step.
- What a row becomes: text (valid UTF-8, no NUL, ≤ 256 KiB) a code block; a png/jpeg/gif/webp by its
  magic bytes (≤ 512 KiB) an inline image; an `.omd` page of the open workspace a page link.
- What is refused, each with a message naming the reason: a folder, more than one row, a path on
  the sensitive list, a binary that claims to be text, an empty file, a file past its cap, a read
  that fails or takes more than 10 s, a page that cannot be edited.
- What crosses to the page is an opaque key, a base name and the content. No host path, root id or
  machine id is in any message or block. Every message has a whitelist parser and is taken only
  from the window it must come from, only while a drag is open.
- The tree's diff is one post in the row's `dragstart` and one in `dragend`. No synthetic drag
  event exists anywhere; the row's `draggable`, `diskDrags.ts`, the drop handlers and the trust
  checks are untouched; no explorer test was edited.
- The overlay leaves on end, drop, Escape, window blur, page hide, the tree frame going or starting
  again, a plain pointer event on it (STRAY: the browser sends none while a native drag runs, so one
  proves the drag is over), or 30 s with no sign of life.
- **A wheel event is not in the STRAY set.** The second re-ruling put it there and gated it (U-T8:
  "if only the scroll step produces a STRAY, remove wheel and re-run"). On the Mac a scroll made
  while a drag is held reaches the overlay as a trusted wheel event (recorded: `wheel`, buttons 1,
  between `dragenter` and `drop`; no pointer event arrived). It cancelled 20 of 20 paced drops.
  Linux under X11 delivered none.

## What was measured

Real pointer on both machines (CGEvent on the Mac, xdotool under Xvfb on Linux), 20 drops a run,
the installed build's own `drop.html`. "Landed" = the block is at the line the pointer was on.

| Run | Linux | Mac (Apple M6) |
|---|---|---|
| quick (U-T7 ×3 / U-T6) | 20/20, 20/20, 20/20 | 20/20, and 20/20 again after the wheel change |
| pane zoom 80 % (U-T2) | 20/20 | 20/20 (measured before the wheel change, which this mode does not exercise) |
| pane zoom 125 % (U-T2) | 20/20 | 20/20 (same) |
| window zoom 91 % | 20/20 | not run |
| paced like a person, scroll mid-drag (U-T8 ×3) | 20/20, 20/20, 20/20 | 0/20 with the wheel in the STRAY set; 20/20, 20/20, 20/20 without it |
| STRAY before the release, any run | 0 | 20 of 20 with the wheel in the set; 0 without it |
| overlay left hit-testable after a drag | 0 | 0 |
| tree after the drops | unchanged | unchanged |
| insertion line paint, p95 (U-T4 ≤ 16 ms) | 0.4–2.0 ms | 0.6–2.2 ms |
| first dragover after the overlay appears (≤ 100 ms) | p50 4–8 ms, worst 44 ms | p50 2–5 ms, worst 9 ms |

Evidence: `linux-gate*.txt`, `mac-drop-gate-1-wheel-in-set.txt` and `mac-drop-gate-2-no-wheel.txt` under
`/mnt/storage/dlesieur/research/glass-k5/`. Code gates on osionos `5b81acd39`: quality, the whole
canvas suite, the bridge-stub drop specs and the neighbouring drag specs, all green.

## Consequences

- A file from another machine can be placed anywhere in a page body by dragging its row.
- **The page does not scroll while a file is held.** The overlay is what lies under the pointer, and
  it does not scroll. The place has to be in view before the drag starts. Forwarding the wheel to
  the page would need a new message and its own ruling.
- **Limits.** Windows is off (not measured). One row at a time, never a folder. Images past 512 KiB
  and text past 256 KiB are refused, not shortened. The drop works on page bodies only: not on a
  file tab, a terminal or a database view. The web edition has no folder tree and is unchanged.
- **A drag that rests 30 s away from every page is cancelled without a word**, and a drag whose end
  was lost keeps the overlay until the pointer moves over it. In that second case one press made
  without moving the pointer first is lost, and so is a scroll made before the pointer moves; it
  takes two faults in a row.
- The sensitive list sees only the path inside the opened folder. A folder opened *inside* a
  sensitive one hides its ancestors, so the list over-refuses by name (`etc` as the first segment)
  and can under-refuse there.
- **TD-15 is owed at the merge of `feat/drag-anywhere`:** on that branch a drop on the overlay
  leaves main's drag token alive until its 30 s expiry; the source must revoke it after the page's
  acknowledgement. Develop has no token, so nothing is stale today.

## Kill criteria (from the ruling)

Any drop on the wrong line; any fs reply to the overlay frame; the overlay still hit-testable after
a trusted pointer input reached it; more than one press lost after a drag; any STRAY before the
release. Each means: ship only a menu item "Insert in page" on the row, same content pipeline.

## Alternatives rejected

- **Reading the position from the source frame (D′).** The source gets no position once the
  pointer leaves it; the drop could not be aimed.
- **A pointer drag instead of the row's `draggable`.** Changes the row every other drag depends on.
- **Replaying drag events in the page.** A synthetic drag is not trusted, and the ruling forbids it.
- **The full tree page as the overlay.** It would hold an fs key; the static page holds none.
