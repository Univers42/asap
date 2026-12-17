# Ruling: liquid-tabs (Unit J crossing handle, Unit L liquid tab motion)

Date: 2026-12-16. Magistrate: devil. Brief: the builder's design note (not kept in the repo).
Worktree read: osionos branch `cli/liquid-tabs` (base b65eafa7e), read-only.
Paths below are relative to `apps/osionos/app` in that worktree unless they start with `tests/`.

**State found.** Unit J is already partly drafted. These files are untracked and not wired in:
- `src/widgets/workspace-grid/model/splitterJunction.ts` (64 lines);
- `tests/canvas/splitter-junction.test.ts` (8 cases);
- `tests/e2e/functional/paneJunction.spec.mjs` (5 tests).

`rg junction src` finds nothing in `PaneSplitter.tsx` or `WorkspaceGrid.tsx`. None of Unit L has been started.

---

## Unit J: the crossing handle

### Steel-man

This is the standard interaction in VS Code (orthogonal sashes) and in every tiling editor. The draft model is pure and small:
- It keeps one member per split (`nearestPerGroup`).
- It refuses same-group pairs.
- It joins a collinear divider only when a perpendicular crossing exists, so phone mode (where every divider is one direction) can never join.

Each member keeps its own `applyResize` and governor. The DOM-only write path and the single store commit on pointer-up do not change, and neither does the measured baseline mechanism (p95 13.4 ms). Undoing it is one revert.

### Verdict: PROCEED-WITH-CONDITIONS

| Axis | Score | Why |
|---|---|---|
| Blast radius | 3 | Every multi-pane layout. It sits on the drag hot path and the layout store. |
| Reversibility | 2 | Code revert in one step. A bad `sizes` array that was already saved persists in localStorage (see LJ-7). |
| Cost on failure | 3 | A stuck `body[data-pane-resizing]` keeps content-visibility skipping on (`shell.css:159`) and the cursor wrong until reload. A wrong-length `sizes` array corrupts the saved layout. |
| Confidence | 3 | **Worst axis.** The lifecycle and cost over heavy panes are unproven. |

### Facts the conditions rest on

- **`PaneSplitter.tsx:36-66` already has a lifecycle bug.**
  - It listens only to `pointermove` and `pointerup`, on the handle (64-65).
  - There is no `pointercancel` and no `lostpointercapture`.
  - On a cancel, or when the handle unmounts mid-drag, three things happen: the body flags stay set, `onResizeEnd` never runs, and the rAF loop keeps re-arming.
  - A junction multiplies the number of handles that can be removed mid-drag.
- **`layoutMutations.ts:102-106`:** `setSizes` has no length check.
- **`layoutMutations.ts:26-40`:** `removePane` keeps the split id.
- So if a pane is removed mid-drag, `commitResize` (`WorkspaceGrid.tsx:81-90`) persists a `pending` array of the old length. `workspaceLayout.ts:72-76` (`commit`) then writes it to storage.
- **`WorkspaceGrid.tsx:111-113`:** `onResizeStart` snapshots `split.sizes` from the render closure.
- **`PaneSplitter.tsx:71-73`:** `data-pane-splitter` carries the effective direction, which is "column" for every split in phone mode (`WorkspaceGrid.tsx:30`).
- **`WorkspaceGrid.tsx:109`:** PaneSplitter's only user. DockSplitter is a separate component, so the dock cannot join by accident.

### Conditions

**LJ-1. Where member boxes come from.**
- Boxes are read from `[data-pane-splitter]` inside the grid root only.
- `direction` is the attribute value (the effective direction, so phone mode stays correct).
- `group` is the identity of the split container element.
- `tests/canvas/splitter-junction.test.ts` passes unchanged: all 8 cases.

**LJ-2. Collinear tolerance.**
- It stays `JUNCTION_REACH_PX = 10`, and the joined dividers keep their pixel offset.
- `splitterJunction.ts` carries a `Caveat:` line stating the error case: two flat dividers up to 10 px apart move together even if the user meant only one.

**LJ-3. No chaining.** Exactly one member per split.
- The draft's unit case "only the nearer joins" stays.
- Add one more unit case for three equal columns with a perpendicular divider: only the two dividers adjacent to the pointer move.

**LJ-4. Fresh state at drag start.**
- Each member's `begin` reads the split's current sizes through a ref, not a render closure.
- E2E test: two consecutive junction drags. After the second, all four pane sizes equal the first drag's result plus the second delta (no jump back).

**LJ-5. One idempotent end path.**
- `pointerup`, `pointercancel` and `lostpointercapture` all run the same function, and running it twice is harmless.
- It releases capture, removes all listeners, clears body cursor, `user-select` and `data-pane-resizing`, cancels every member's pending rAF, and calls each live member's `end` once.
- **E2E test:** start a junction drag, close the grabbed handle's pane by keyboard mid-drag, then assert all of the following:
  - `body[data-pane-resizing]` count is 0;
  - `body.style.cursor` is empty;
  - no `flexBasis` write happens on the next 10 frames (MutationObserver);
  - the persisted layout has a valid `sizes` length for every split.
- This end path also fixes the existing single-divider bug.

**LJ-6. Disconnected members are skipped.** On move and on end, a member whose element has `!isConnected` is skipped. Covered by the LJ-5 test.

**LJ-7. `setSizes` refuses a wrong length.**
- If `sizes.length !== node.children.length`, it returns the node unchanged. That is a no-op, not a throw.
- One canvas unit test.
- This closes the storage-corruption path whatever the cause.

**LJ-8. One commit per junction drag.**
- Add an additive store action, `resizeMany(entries)`, that applies every split in one `set` and calls `saveLayout` once.
- `resize` stays as it is for existing callers.
- E2E test: a spy on `localStorage.setItem` for the layout key counts exactly 1 call per junction drag.
- Reason: there are six synchronous subscribers (`settingsDeepLink.ts:71`, `pageLinkBoot.ts:91`, `webTabNeighbours.ts:40`, `useNavHistory.ts:66`, `webTabActions.ts:136`, `usePhoneNav.ts:68`), and three serialise-and-write passes on pointer-up is waste on the only frame the user watches.

**LJ-9. No leftover marks.**
- `[data-junction]` is cleared at the start of every lookup, and on pointerleave, unmount, pane close and tab `dragstart`.
- E2E test: after each of those four events, the count of `[data-junction]` is 0 and the count of visible `.osio-junction-bead` is 0.

**LJ-10. Nothing during a tab or pane drag.**
- The bead always has `pointer-events: none`.
- No lookup runs while `dragActive` (`PaneSplitter.tsx:33`), and the bead is hidden while a drag kind is set.
- The existing drop-near-divider e2e spec still passes unchanged.

**LJ-11. Hover lookup is cheap.**
- The lookup runs on `pointermove` over a splitter strip only, coalesced through rAF to at most one per frame.
- Test: with the CDP pointer resting and wiggling over a crossing for 60 frames, the lookup counter (a test hook or a performance mark) is at most 60.

**LJ-12. The cross does not tear.**
- Every member's `flexBasis` write for a given pointer position lands in the same frame.
- Measure it with MutationObserver timestamps in the perf spec: write frames whose members differ count 0.
- If the separate governors desync (one backs off after a slow frame and the others do not), replace them with one shared tick for the drag, with one governor and the members written in a loop.

**LJ-13. Budget on the baseline content.**
- Add a "junction" case to `tests/e2e/perf/paneResize.perf.spec.mjs`: a diagonal sweep from the 2×2 centre on the same 400-block page.
- Write-frame p95 ≤ 20 ms (the existing `FRAME_BUDGET_MS`).
- The count of frames over `DROPPED_FRAME_MS` (25) is no higher than the "columns" case in the same run.
- Record the numbers in the PR.

**LJ-14. Budget on heavy panes.**
- Run the same diagonal sweep once with the four panes holding a database view, the code editor, a whiteboard and the Second Brain graph.
- Junction p95 ≤ max(20 ms, 1.25 × the single column-divider p95 on the same content in the same run).
- If it fails, apply LJ-12's shared tick and re-measure. If it still fails, Unit J does not ship. No budget widening.

### Answers to Q1-Q3

**Q1. Member lookup.**
- **Two dividers of one split:** refused by the model (`group` equal). There is a unit case.
- **Three columns:** only the adjacent bars move (LJ-3). Chaining across the row is refused because it would move panes far from the pointer.
- **Nested splits:** correct, because `group` is the container and T-junctions move two dividers (unit case + e2e `:86`). The 10 px collinear join (LJ-2) misfires only when two flat dividers of different columns sit within 10 px of each other. In that case they move together and keep their offset, which is the intended behaviour at a near-aligned grid. Best-effort judgement: acceptable.
- **Phone:** every divider is "column", so there is no perpendicular divider and the result is `[grabbed]`. There is a unit case.

**Q2. Lifecycle.**
- **Lost capture and mid-drag layout change:** LJ-5, LJ-6, LJ-7.
- **Leftover marks:** LJ-9.
- **pointer-events-none during a tab drag:** LJ-10.
- **The 3 resize commits:** LJ-8.
- Touch stays out of scope: there is no `touch-action` (`PaneSplitter.tsx:79-83`), as before. LJ-5 stops a browser touch cancel from leaving the stuck state.

**Q3. Gate soundness.**
- The harness times rAF start to a MessageChannel post. It does not see raster or GPU time, and it runs at 60 Hz headless.
- So the gate is a main-thread gate only. That is the right measure for flexBasis writes, which cost layout, not composite.
- The governor ignores frames between 16.7 and 34 ms, so a junction that costs 25 ms per frame would never back off. LJ-13's dropped-frame comparison catches that.
- What to do on failure: LJ-14.

---

## Unit L: liquid tab motion

### Steel-man

Everything is CSS on elements that already exist (`.osio-tab-slot`, `.osio-drop-zone`, the settle class), plus one optional `setDragImage` clone.
- Hit-testing is untouched: `readTabSlots` uses `offsetLeft` of `[data-drop-item]` (`tabDropHint.ts:59-61`), and the slot has no `data-drop-item` (`TabStrip.tsx:70`).
- Line mode is left alone.
- The excluded items (particles, the page-drawn carried tab, the goo filter) are exactly the expensive and fragile parts.

### Verdict: PROCEED-WITH-CONDITIONS, with backdrop-filter refused on the drop zone and the drag image

| Axis | Score | Why |
|---|---|---|
| Blast radius | 2 | The tab strip and pane drop overlay. Line mode and hit-testing are untouched if the conditions hold. |
| Reversibility | 1 | CSS plus one small helper. One revert. |
| Cost on failure | 2 | A misplaced slot, the lens staying off, or a stray clone node. No data at risk. |
| Confidence | 3 | **Worst axis.** Drag-image timing and the Mac look are unverified, and the synthetic DnD spec cannot see the drag image (`tests/e2e/functional/tabDragMotion.spec.mjs:3-6`). |

### Conditions

**LL-1. Line mode is unchanged.**
- Left/right placement applies under the Slide mode selector only.
- `tabDragMotion.spec.mjs:102-103` (Line slot `offsetWidth` 2, neighbours `transform: none`) passes unchanged.

**LL-2. The slot is placed correctly on a scrolled strip.**
- `left`/`right` are in the scroll container's content coordinates. The list is `overflow-x-auto`, see `TabStrip.tsx:44-52`, and `dropAt` uses scroll coordinates at `useTabStripDrop.ts:71-78`.
- New e2e case: on an overflowing strip scrolled to the end, the slot's `getBoundingClientRect()` centre is within 2 px of the drop edge the old `translateX` gave for the same index.
- The existing spec asserts only count and width (`:83`, `:88`, `:102`). The brief's line 130 claim that it asserts position is false, so this new assertion is mandatory.

**LL-3. Leading and trailing edges come from a direction attribute.** Which edge is fast and which is slow is chosen by a travel-direction attribute set in the same render as the new hint, not derived from CSS.

**LL-4. The two-frame snap covers the new properties.**
- The snap rule (`motion.css:251-254`, `transition: none` under `[data-drop-snap]`) is extended to `left`, `right`, `inset` and every glass pseudo-element on the slot.
- Test: on the first hint after entering the strip, the slot is at its target position in the next frame (no glide in from 0).

**LL-5. The preview matches the real strip.**
- `TabDragPreview.tsx:99` uses the same slot markup and placement as `TabStrip.tsx:70`.
- `motionPrefs.spec.mjs:210-213` passes.

**LL-6. How the slot looks under Liquid Glass.**
- The slot wears its own paint: the fill, gloss and rim recipe of `liquid-glass.css:211-213`, with no anchor positioning, no `backdrop-filter` and no outer `box-shadow`.
- The strip's `::before` lens still opts out during the drag (`liquid-glass.css:166-205`).
- `rg 'backdrop-filter' src/**/liquid-glass.css` stays empty. That is the line 21-22 rule.
- The no-outer-shadow rule is `liquid-glass.css:23-28`, from ADR 0099 LF31: a neighbour's shadow makes the files-edition frame count as obscured.

**LL-7. Settle ends on the settle animation.**
- `onSettled` fires only when `e.animationName === "osio-tab-settle"`. Today `TabButton.tsx:58` fires on the first `animationend` on the tab, and a new blur or sweep animation could end first.
- Alternatively, the blur and sweep are keyframes inside `osio-tab-settle` itself.
- E2E test: after a drop, `[data-settling]` count reaches 0 within settle duration + 100 ms. This brings the lens back, because the opt-out is `:has([data-settling])` at `liquid-glass.css:168`.

**LL-8. Nothing changes the tab at rest.**
- After settle, the landed tab's computed `filter` is `none` and its `transform` is `none`.
- No `overflow: hidden` is added to `.osio-tab`, which would clip the close button's inset focus ring at `TabButton.tsx:81-89`. The sweep is a pseudo-element clipped by its own `border-radius` and `clip-path`.
- E2E test: computed styles after settle.

**LL-9. No backdrop-filter on the drop zone, and dragover stays cheap.**
- `.osio-drop-zone` gets fill, rim and gloss only. Evidence for the refusal: `liquid-glass-surfaces.css:9-10` (59.0 to 24.4 fps measured under a scrolling page), `liquid-glass.css:21-22`, and the zone sits over the live pane content.
- The pointer-glow variables are written with `zoneEl.style.setProperty`, rAF-coalesced, on the zone element only, never through React state, the pane or the body.
- Test: a render counter on PaneViewImpl shows zero extra renders across 30 dragovers within one zone. Today `usePaneDnd.ts:48-53` calls `setZone` on every dragover, but `PaneView.tsx:202` memo plus the unchanged zone value must keep it at 0.

**LL-10. The drag-image clone is safe and always removed.**
- It is appended to `document.body` at `left: -10000px`, with `aria-hidden="true"` and `inert`.
- It is built from scratch or stripped of `draggable`, `data-tab-id`, `data-drop-item`, `data-active` and the close button.
- It has no `backdrop-filter`.
- Removal is scheduled in a `finally` through `requestAnimationFrame`, and repeated on `dragend`.
- If `setDragImage` throws or the clone fails to build, the drag still starts with the default image.
- E2E test: zero clone nodes after a completed drag, after an Escape cancel, and after a forced throw (test hook).

**LL-11. Frame cost of a tab drag.**
- One tab drag across a strip of 12 tabs over the 400-block page, in Slide mode under Liquid Glass.
- p95 frame interval ≤ 20 ms, and dropped frames (> 25 ms) are no higher than the same drag with the old CSS in the same run.
- Moving `left`/`right` is main-thread layout, where today's `transform` is composite only, so this must be measured, not assumed.

**LL-12. Reduced motion and reduced transparency.**
- Under `prefers-reduced-motion`, no blur, sweep or spring overshoot is visible: the duration tokens are 0.01 ms, and the blur keyframe must not hold at its start value.
- Under `prefers-reduced-transparency`, the glass paint reverts like `liquid-glass-surfaces.css` ~204.
- One e2e emulation case for each.

**LL-13. File size.** The tab-drag block moves out of `motion.css`, which is at 280 lines against the 300-line rule, into its own sheet before new rules are added.

**LL-14. Real drag check.**
- Before release, one real (non-synthetic) drag on Electron Linux and on the Mac confirms three things:
  - the clone is the drag image;
  - no clone stays in the DOM;
  - the drop lands.
- If the clone is not taken (because of timing), drop the clone and keep the default image. That is the fallback, not a blocker.

### Answers to Q4-Q6

**Q4. The motion.css contract and `tabDropHint.ts`.**
- The contract at `motion.css:179-184` keeps hit areas on resting boxes. L does not touch `offsetLeft`/`offsetWidth` of `[data-drop-item]`, so `readTabSlots` is unaffected.
- The spring can overshoot (`motion.css:43`), but that is visual only.
- `filter` on the landed tab creates a containing block and a stacking context during settle only (LL-8 removes it at rest).
- Overflow is refused (LL-8).
- Clone failure modes: LL-10 and LL-14. `dragSession.ts:41-42` defers `dragTabId` one frame "so the browser has already taken its drag image". This implies synchronous dragstart DOM changes are captured, which is consistent with doing the clone inside dragstart. It is unverified on Electron and the Mac.

**Q5. Backdrop-filter on the drop zone: refused** (LL-9).
- Measured cost: 59.0 to 24.4 fps (`liquid-glass-surfaces.css:9-10`).
- The material rule allows it only on floating layers above 767.98 px (`liquid-glass-surfaces.css:133-151`).
- The zone is not floating; it covers live content.
- The transparent z-10 capture layer (`PaneView.tsx:191`) sits under the overlay (z-20, `PaneDropOverlay.tsx:29-34`), so a blur would sample the capture layer plus pane content every frame of the drag.
- The files-edition TreeOverlay iframe (`PaneView.tsx:114-121`) is `pointerEvents: "none"`. It sits at the popover layer, above the zone, so it is unaffected. A blur would not reach into it anyway (it is a separate document).

**Q6. Refusing particles and the page-drawn carried tab: defensible.**
- The owner wrote "or a particle effect", so it is an alternative, not a requirement.
- A page-drawn carried tab needs dragover coordinates. Native DnD gives none over native views and other windows, so the tab would freeze or vanish at the edge (best-effort judgement).
- The goo filter is an SVG filter over a moving region, which is the same cost class LL-9 refuses.

---

## Q7. Kill criteria (either unit; each is one revert)

1. Any report, or any test, that finds a stuck `body[data-pane-resizing]`, a stuck `[data-junction]`, a visible bead with no hover, or a leftover drag-image clone after the drag ends.
2. Any drop that lands at a different index than the slot showed, or a lost drop.
3. `[data-settling]` not clearing, which leaves the Liquid Glass lens off.
4. A junction or tab-drag p95 over its threshold on re-measure (LJ-13, LJ-14, LL-11) after the named fallback.
5. A saved layout with a `sizes` length that differs from its split's child count.
6. The owner rejects the look or the handle on the installed app. Revert that unit; do not tune it in place.

## Facts I could not confirm

- **The brief's line 130: false.** The motion specs do not assert the slot transform; they assert only count and width (`tests/e2e/functional/tabDragMotion.spec.mjs:83,88,102`).
- **Drag-image capture timing:** unverified on Electron Linux and the Mac. The synthetic spec cannot see it.
- **Junction cost over heavy panes:** unmeasured (LJ-14).
- **The Mac look:** unseen, because the console was locked.
- **The owner's meaning:** the reading of "point between the edge of multiple span like accross 4 multi-tbas" as a crossing handle is unconfirmed. It is additive and does no harm if wrong.
- **Whether React batches three `resize` commits into one render:** unmeasured. LJ-8 makes it irrelevant.
- **Whether `useTreeOverlay` ever lifts `pointerEvents: "none"` during a tab drag:** unconfirmed. Only the inline value at `PaneView.tsx:119` was read.

Best-effort judgements are labelled as such above. Everything else cites a file and line in the worktree.

---

## Outcome of the gates (builder, 2026-12-17)

Shipped as osionos `0684e88a0` (Unit J), `f9acaa1fc` (Unit L) and `bcc8ff97a` (perf spec scope).
Where the build departs from a condition, it says so here.

| Condition | Outcome |
|---|---|
| LJ-8 one save per drag | Met by changing the store action to `resize(entries)` instead of adding `resizeMany`: WorkspaceGrid was the only caller, so the old signature would have been dead code. |
| LJ-13 dropped frames ≤ columns | Met with an allowance of 2 (`NOISE_DROPS`, with a Caveat): the same column drag on the same code dropped 0, 13, 1, 0 and 0 frames across five runs on this shared host. p95 cost: columns 12.9–14.9 ms, crossing 15.1–15.9 ms, torn frames 0. |
| LJ-14 heavy panes | Measured on the Home dashboard, a 400-block page, the Tasks database and a 2 000-line file in the code editor: crossing p95 10.8 ms against columns 12.8 ms. The gate build serves no graph engine and no whiteboard, so those two panes are still owed, in the desktop build. |
| LL-4 first hint | The gap opens at drag start where the carried tab was, with transitions off; the first move from there is a real move and glides. |
| LL-9 zone renders | 0 React commits over 30 dragovers in one zone. A `setZone` updater returning the same zone still committed once after each change, so the zone is compared against a ref before any update. |
| LL-10 drag image | No clone: the tab is marked `data-drag-lift` for one frame. Whether the browser paints the image after `dragstart` returns is LL-14's check on each desktop. |
| LL-11 tab drag cost | Production build, 240 frames, 12 tabs over a 400-block page: Slide p95 frame cost 3.0 ms (max 4.1) against Line's bar 1.3 ms; interval p95 16.7 ms; 0 dropped frames each. |
| LL-14 real drag | Owed on Electron Linux and the Mac with the release. |
| Particles | The owner asked for them after this ruling, then withdrew the request on 2026-12-17 and asked for a better move of a tab's content into another pane instead (next unit). |
