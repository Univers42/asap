# 0127. A tab dropped on a pane's edge shows the pane it will make, and that card becomes the pane

- Status: accepted. Devil verdict PROCEED-WITH-CONDITIONS, 2026-12-17: conditions LM-1–LM-13 and kill
  criteria K1–K4, in `DRAFT-pane-drop-ruling.md`.
- Date: 2026-12-17
- Builds on: 0126 (the liquid tab motion and the glass drop area)
- Deciders: devil (ruling); osionos owner (request below); builder

## Context

The owner, 2026-12-17, about moving a tab's content into another pane: "improve the tabs's content into
another pane because the one we have are aweful". The same message withdrew the particles asked for
earlier.

Before this, the drop area was a flat tinted box covering half the pane or all of it. It did not say
what would land there. On the drop it vanished, and the new pane grew in somewhere else.

## Decision

- The drop area is a card in the place the drop takes. On an edge, the card is the future pane. In
  the middle, the card covers the whole pane, where the tab will open. The card shows the icon and
  title of what is carried, through the same component as the tab strip (`TabGlyph`). A sidebar
  page shows as the tab it will open as, and a folder shows nothing. The card's paint is the drop
  area's paint from 0126.
- On a drop on an edge, a copy of the card is added to `<body>` and travels into the new pane's
  measured box and fades, on the slow duration and the spring easing. The new pane fades in under it
  (`data-pane-enter="drop"`). A pane made by the split button keeps its grow-in
  (`data-pane-enter="split"`). The copy is removed when its motion ends, when it is cancelled, and
  by a backstop timer. With reduced motion no copy is made.
- `splitWith` and `splitMoveTab` return the new pane's id, and the fresh-pane mark records whether a
  drop or a split made the pane. Existing callers are unchanged. The script-driven motion reads its
  tokens through one helper (`motionTokens.ts`), which is now shared with the launcher.

**Refused:** scaling or clipping the pane itself (`.out-of-scope/pane-content-scale-on-drop.md`),
and keeping the card's position in the layout store or in a timed slot.

## Consequences

- Measured on the production build, median of five drops onto a 400-block page: drop to the second
  frame 30.8 ms before, 30.9 ms after; p95 frame interval over the 520 ms after the drop 16.8 ms
  both (`tests/e2e/perf/paneDrop.perf.spec.mjs`).
- Still open (M2): an edge drop wraps the pane it lands on in a new split, so that pane is rebuilt
  and shows its loading placeholder. It showed for 14 ms (one frame) in the harness; on a heavy page
  in the desktop it may last longer. It needs its own ruling.
- One revert.
