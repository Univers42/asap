# Ruling: Unit M, a tab's content moved into another pane (devil, 2026-12-17)

osionos branch `cli/liquid-tabs` @ 00f7cc65b. LL-9 and LL-12 (DRAFT-liquid-tabs-ruling.md) still bind.
## Steel-man
The proposal links the preview to the result, which is the thing missing today: the zone vanishes on drop
and an unrelated `osio-pane-enter` (opacity 0 + scale .97, tab-drag.css:211-219) plays somewhere else.
It reuses what exists (fresh-pane marks, spring and duration tokens, LL-9's paint-only zone) and adds no
dependency. The card-with-title idea is right. The mechanism of step 2 is where it breaks.

## Facts the ruling rests on
- Every edge drop wraps the target pane in a new split with a new id (layoutMutations.ts:53-56). At the root
  the element type changes PaneView→SplitView (WorkspaceGrid.tsx:24); inside a split the Fragment key changes
  (WorkspaceGrid.tsx:34). So the target pane remounts on every split drop, and since `commit` makes the new
  pane active (workspaceLayout.ts:260,275) the target remounts inactive and shows the deferred placeholder
  (PaneView.tsx:128,183) until an idle tick. The moved tab also remounts in the new pane (60-150 ms per page,
  PaneView.tsx:73). The drop task therefore holds at least one page mount, and the frames right after it hold
  passive effects. Any grow that runs on the main thread stutters exactly then.
- The card lives in the target pane's body, below its tab strip, inset 4 px (PaneDropOverlay.tsx:17-23). The
  new pane includes its own strip. Card→pane is therefore always a non-uniform scale (sx ≠ sy). When the drop
  removes the source pane (its last tab, workspaceLayout.ts:273), the layout reflows and the new pane can lie
  entirely outside the card's rect: [A | B], A's last tab onto B's left edge, gives a card at 50-75 % of the
  width and a new pane at 0-50 %.
- The CSS gate tests (tests/canvas/tab-drag-css.test.ts:25,29,35) scan CSS only. A WAAPI duration in TS is
  invisible to them. The precedent reads tokens at run time (launcherMotion.ts:28-41).
- freshPanes.ts is already the one home for "a pane a drop or split made": module state, kept out of the
  persisted layout on purpose (freshPanes.ts:13-14).

## Answers
**Q1. Scale the pane: refused. Clip the pane: refused. The card travels instead.** Scaling a page for
260 ms with sx ≠ sy stretches text. Content that measures itself on mount (getBoundingClientRect inside a
transformed subtree returns scaled sizes: boards, editors, virtualised lists) can keep a 0.9× size. A
`clip-path: inset()` cannot express a new pane that lies outside the card. Whether a clip-path animation is
composited in this Electron's Chromium is UNKNOWN, and if it is not, it stutters through the mount described
above. Decision: a detached ghost of the card, with no content, animates a composited transform plus opacity
from the card's rect to the new pane's measured rect and fades out. The pane under it plays opacity only.
Nothing is ever scaled or clipped on the pane.

**Q2. Neither a timestamp slot nor the layout store.** The rect never leaves the drop handler. The handler
measures the card, appends the ghost, calls the mutation (which now returns the new pane id; the change is
additive), and on the next animation frame measures `[data-osio-pane=<id>]` and animates. The only thing that
reaches PaneView is the existing fresh mark, widened to carry its kind: `markFreshPane(id, "drop" | "split")`.
The "last drop + 500 ms" slot is refused: a button split within the window consumes it. The layout store is
refused because it is persisted and every subscriber is notified, while a DOMRect is view state.

**Q3. With Q1 as ruled, none.** The pane gets no transform, clip or filter, so `contain: layout paint`, the
kept tabs' `content-visibility` and the TreeOverlay iframe see nothing new. The ghost sits in `document.body`,
outside every pane's containment. The remount facts above exist today, are out of Unit M's scope, and are
recorded as M2.

## Risk (1-5)
Blast radius 2 (the drag/drop path of the workspace grid, client only). Reversibility 1 (one revert, no data).
Cost on failure 2 (the worst case is a stuck ghost; it has pointer-events none, so no click is lost).
Confidence 3, **the worst axis**: three things are unverified. That a rAF after a React discrete-event drop
sees the committed DOM. That a composited WAAPI started in the drop task survives the following long tasks.
That getBoundingClientRect under pane CSS zoom matches the painted card.

## Verdict: PROCEED-WITH-CONDITIONS
Sound *if* the pane itself is never transformed, and the card travels as a ghost that is always removed.

## Conditions (acceptance criteria)
- **LM-1. Nothing on the pane.** From drop until drop + 2× dur-slow, every rAF sample of each `[data-osio-pane]`
  has computed transform, clipPath and filter = none. Test: tabDragMotion "split drop … grows in", extended.
- **LM-2. The ghost is safe and always removed.** It is one element in body, aria-hidden, inert,
  pointer-events none, with a z-index below `--osio-z-popover`. It has no backdrop-filter and no outer shadow
  (inset rim only). It is removed on finish, on cancel, and by a 2× dur-slow + 100 ms backstop. Test: 0 ghosts
  1 s after the drop, also after 20 consecutive drops, with computed backdropFilter none (tabDragLiquid, new).
- **LM-3. The end rect is measured, not computed.** Test: A's last tab onto B's left edge (source removed);
  the ghost's last keyframe equals the new pane's rect ±2 px. The same holds at the phone viewport, where the
  split renders as a column.
- **LM-4. Q2 as ruled.** splitWith/splitMoveTab return the new id, and existing callers are unchanged. The
  fresh mark carries "drop"|"split", is consumed once and cleared by forgetFreshPane. No timestamp, no store
  field. Test: a unit test of freshPanes, plus e2e: splitActivePane right after a drop plays osio-pane-enter
  and creates no ghost.
- **LM-5. A drop-made pane enters by opacity only.** It gets `data-pane-enter="drop"`. A split by button keeps
  osio-pane-enter as is. Test: the split spec asserts `data-pane-enter="drop"` and LM-1.
- **LM-6. A center drop has no ghost** and no new pane. Test: center-drop spec, 0 ghosts.
- **LM-7. Card paint.** Fill, rim and gloss only. The part of the pane that stays gets no scrim. Test:
  tab-drag-css.test.ts passes unchanged, and LL-9's no-blur assertion stays.
- **LM-8. The label renders text only and costs nothing on dragover.** Icon and title use the tab strip's
  existing renderer (no second icon renderer). They resolve from dragTabId through the layout store, or from
  draggingId through the page store. A folder or an unresolved item shows no label. The label is its own
  component under PaneDropOverlay. Test: the e2e title for a tab and for a sidebar page. The LL-9 counter
  stays at 0 pane renders, and a label render counter is also 0 across 30 dragovers in one zone.
- **LM-9. Contrast.** The label is ≥ 4.5:1 on the card fill in light, dark and Liquid Glass, measured after a
  live theme switch. Test: a contrast eval in the new label spec.
- **LM-10. Tokens and reduced motion.** The WAAPI duration and easing are read from --osio-dur-slow and
  --osio-ease-spring through ONE helper, extracted from launcherMotion.ts:28, not copied. Under reduced motion
  (OS setting or app data-motion) no ghost is ever appended. Test: LL-12 reduced-motion case extended, with
  0 ghosts appended (MutationObserver) and pane getAnimations() empty after the drop.
- **LM-11. Reduced transparency, more contrast and forced colours.** The card is opaque surface + 2 px accent
  border, and LM-9 holds. Test: LL-12 transparency case extended.
- **LM-12. Measured perf, with the artifact committed.** The p95 dragover interval across 4 panes is ≤ 20 ms.
  The drop→2nd-frame time and the p95 frame interval over the dur-slow window after the drop are measured
  before/after on one heavy-page fixture, median of 5 runs. Accept if the drop frame is ≤ before + 3 ms and the
  grow-window p95 is ≤ before + 2 ms.
- **LM-13. Zoom and the files edition.** At pane zoom 1.5, the ghost's first keyframe equals the painted card
  ±2 px, or the spec SKIPs with the reason when the zoom flag is off. In the files edition, the existing
  tree-drop spec passes after a split drop.

## Kill criteria (each is one revert)
- K1: any run leaves a ghost in the DOM → revert the ghost, keep the card and label.
- K2: LM-12 fails → revert to osio-pane-enter for every drop.
- K3: the LL-9 or label render counter is > 0 → revert the label.
- K4: the owner looks at the installed build and still calls it awful → do not tune the ghost. M2 is next.

## M2 (named, not ruled)
The target pane remounts on every split drop and shows a placeholder (Facts, bullet 1). That is likely part
of "awful". Fixing it means rendering panes keyed by id, independent of tree shape. It needs its own brief
with the before numbers from LM-12.

## Outcome of the gates (builder, 2026-12-17)

Shipped as osionos `5a4396d5d` (with the test refactor `fc9df9ec4`). Every condition has its test in
`tests/e2e/functional/paneDropCard.spec.mjs` unless named.

| Condition | Outcome |
|---|---|
| LM-1, LM-3, LM-5 | Last tab of a pane onto the other's left edge: no transform, clip or filter on any pane over 600 ms; the copy's last keyframe lands on the new pane within 2 px; the pane carries `data-pane-enter="drop"`. |
| LM-2, LM-4, LM-6 | 20 drops (10 edge, 10 centre): 10 copies made, 0 left after 1 s; a split by button after a drop grows in with no copy. The copy is `aria-hidden`, inert, `pointer-events: none`, no backdrop-filter. |
| LM-8 | The card names a tab and a sidebar page (`TabGlyph` shared with the strip); 0 React commits over 30 dragovers stays (tabDragLiquid LL-9). |
| LM-9 | Label contrast ≥ 4.5:1 after a live switch to every shipped theme. |
| LM-10, LM-11 | Reduced motion: no copy, no running animation on a pane. Reduced transparency: the card is opaque with a 2 px border. |
| LM-12 | Median of five drops, production build: drop to second frame 30.8 ms before, 30.9 ms after; p95 frame interval over the next 520 ms 16.8 ms both. |
| LM-13 | At pane zoom the copy starts on the painted card within 2 px (the card must be at rest: it grows in from 96 %). The files edition's tree-drop specs pass (7/7, bridge stub). |
| M2 | The pane dropped onto still remounts; its placeholder showed for 14 ms (one frame) in the harness. Not ruled yet. |
