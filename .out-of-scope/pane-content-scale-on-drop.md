# Scaling or clipping a live pane to animate a drop

Decided: 2026-12-17, devil ruling Q1 in `docs/adr/DRAFT-pane-drop-ruling.md` (Unit M).
Holds while: the drop card is an inset rect inside the pane body (so card to pane is a non-uniform scale), and
compositing of clip-path animations in the shipped Electron is unmeasured.

## The concept

Grow the new pane out of the drop card by animating the pane itself: a WAAPI translate+scale on the whole
page, or a clip-path/inset on its frame.

## Why not

- The card excludes the tab strip and a 4 px inset (PaneDropOverlay.tsx:17-23), so sx ≠ sy and text stretches
  for the whole duration.
- A page that mounts under a transform measures itself scaled (getBoundingClientRect), and boards, editors and
  virtual lists can keep a wrong size.
- A clip cannot start outside the pane. When the drop removes the source pane (workspaceLayout.ts:273), the new
  pane may not intersect the card at all.
- The drop task already holds a page mount (the target remounts, layoutMutations.ts:53-56). A non-composited
  clip stutters exactly then.

What is allowed: a detached ghost of the card travels to the new pane's rect (LM-1..3).

## What would change the answer

A measured composited clip-path animation in the shipped Electron with no dropped frame during a page mount,
AND a geometry where card and pane share an aspect (uniform scale), AND a page proven to mount correctly under
transform.

## Prior requests

- 2026-12-17 pane-drop brief, step 2.
