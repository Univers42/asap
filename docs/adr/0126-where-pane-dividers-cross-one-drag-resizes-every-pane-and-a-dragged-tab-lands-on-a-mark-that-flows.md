# 0126. Where pane dividers cross, one drag resizes every pane; a dragged tab lands on a mark that flows

- Status: accepted. Devil verdict PROCEED-WITH-CONDITIONS for each unit, 2026-12-16: conditions
  LJ-1–LJ-14 (crossing) and LL-1–LL-14 (tab motion), in `DRAFT-liquid-tabs-ruling.md` with the
  outcome of every gate.
- Date: 2026-12-17
- Deciders: devil (ruling); osionos owner (request below); builder

## Context

The owner, 2026-12-16, asked for two things. Pointing where the dividers of several panes meet,
"across 4 multi-tabs", should resize all of them, each frame drawn in about 20 ms. Moving a tab
should feel premium: liquid glass that moves "like a real liquid", or particles, as long as the
effect makes sense.

Before this, each divider was its own drag. A 2×2 grid has three dividers in three nested splits,
so resizing all four panes took two drags. A tab drag showed a dashed box (or a bar) that jumped
from gap to gap.

## Decision

**Unit J: the crossing.**

- Dividers within 10 px of the pointer that cross the grabbed one join the drag: the nearest one per
  split, and a collinear divider of another split only when it is across a crossing. Hovering there
  lights the joined seams, shows a move cursor, and puts a small accent dot on the crossing.
- One drag session (`dividerDrag.ts`) writes every member's cells in the same animation frame, under
  one governor, and saves the layout once when the pointer is released. Pointer cancel, lost capture
  and a pane closed mid-drag all end it through the same path.
- `setSizes` refuses a sizes list whose length does not match its split.

**Unit L: the tab motion.**

- The landing mark is one shape (`TabDropSlot`) placed by its left and right edges. The edge on the
  side it is moving toward moves on the short duration and the other follows on a longer one, so
  the shape stretches and pulls back together. Under Liquid Glass it wears the selected tab's lens
  fill, gloss and rim. Neighbouring tabs part on the spring token.
- The landed tab swells in (`osio-tab-settle`), and under Liquid Glass one light crosses it. The
  settle ends on that animation's name only, and the tab keeps no transform, filter or clip
  afterwards.
- The pane drop area is tinted glass with a light under the pointer. Its position is written on the
  box once a frame, and the zone renders only when it changes.
- Line mode, the settings sample, and the reduced-motion and reduced-transparency modes keep their
  behaviour: in reduced motion the mark jumps, and in reduced transparency the area is solid.

**Refused:** particles (no premium product does a burst on drop, and they would compete with the
content), a carried tab drawn by the page during a native drag (it would have to follow the
pointer outside the browser's drag image), and any `backdrop-filter` on the mark, the drop area or
the drag image. A blur under a pane's reading ground measured 59.0 → 24.4 fps (the app's floating-
layer rule).

## Consequences

- Measured on the production build: the crossing of four text panes costs p95 15.1–15.9 ms a frame,
  against 12.9–14.9 ms for the column divider alone, with no torn frame. On four heavy panes
  (dashboard, long page, database, code editor) it costs 10.8 ms against 12.8 ms. A tab dragged
  across 12 tabs costs p95 3.0 ms a frame with the liquid mark, against 1.3 ms for the bar, with
  0 dropped frames. Specs: `paneResize.perf.spec.mjs`, `tabDrag.perf.spec.mjs`.
- Owed: a graph pane and a whiteboard pane in the crossing measurement (the test build has neither),
  and one real drag on Electron Linux and on the Mac to see the drag image (LL-14).
- The mark's edges are layout properties. They were measured on 12 tabs, but a strip of hundreds
  of tabs was not.
- Each unit is one revert.
