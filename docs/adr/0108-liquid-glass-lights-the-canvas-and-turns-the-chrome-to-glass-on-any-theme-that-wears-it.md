# 0108. Liquid Glass lights the canvas and turns the chrome to glass on any theme that wears it; existing users are not moved

- Status: accepted (devil verdict PROCEED-WITH-CONDITIONS, 2026-12-14, conditions G-1–G-40;
  default-on for existing users BLOCKED)
- Date: 2026-12-14
- Amends: 0103 (LG10, LG13, LG15, LG16, D6)
- Deciders: devil (ruling); osionos owner (requests below); builder

## Context

The owner, 2026-12-14, on the shipped Liquid Glass theme (0103):

- "improve a lot the style of the glass effect … like the background of pages the components
  … cumulate those effect on all themes to make it truly feel premium … the search bar too has
  to be improve the panels should have a glass liquid perfect"
- "when i click on buttons or triggerable divs … this beautiful color … appear … a real glass
  effect like apple with the distortion of element on the background … keep all the component
  really clean"

As shipped by 0103, the material tinted and blurred floating layers only (88 % light / 94 % dark
tint) and edged controls. Persistent see-through chrome waited on a files-frame probe (LG13, D6).
The material was reachable only by picking the Liquid Glass theme.

Facts the ruling rested on:

- "Chose a Surface" cannot be detected. `persistAppearance` writes the whole appearance object,
  and the Classic, Paper and Soft presets store `surface: "solid"` (osionos
  `src/shared/config/stylePresets.ts`). A default-on for people who never picked would also
  move people who did.
- A nested `backdrop-filter` redraws its parent's tint: the launcher's sticky section labels
  showed as bands over the panel (seen in screenshots, both modes).
- IOv2 `isVisible` in an `app://files` frame turns false under a neighbour's outer shadow, not
  under an ancestor's translucent background (ADR 0099 LF31, measured on 0.6.21).

## Decision

Liquid Glass becomes a lit glass scene, and any theme can wear it.

- **Reach.** A Surface value "Liquid Glass" (and a Style preset of the same name) puts
  `data-material="liquid-glass"` on any theme. One writer owns the attribute
  (`src/shared/config/material.ts`); index.html mirrors it before paint. A theme refuses the
  material with `"material": "none"`; High Contrast does. Safe mode and the themes flag off
  write none. A stored `surface: "solid"` is never migrated.
- **Canvas.** Four soft lights from the accent, hue turned 0/+70/−55/+160°, lightness held in a
  band per mode, and a 7 % grain. Static.
- **Glass chrome, no blur.** The sidebar card, the pane's tab strip (the pane turns opaque
  2.25rem down, so the page is read on solid) and the search field. Desktop width only, not
  compact, zen or the peek sidebar. Secondary text is lifted on these grounds.
- **Floating layers.** One `blur(28px)` with a squeezed backdrop (`contrast(0.3)
  brightness(1.6)` light, `brightness(0.35)` dark) at 75 % / 70 % tint. The launcher's section
  labels no longer pin. The launcher keeps the shared overlay chrome: no glow, no extra
  radius, its focus ring untouched (G-10).
- **Press light.** A held button, menu row, tab or the search field shows two blurred inset
  lights (accent and a turned hue) and its secondary text inks in. All inset: nothing paints
  outside the control, so a files frame cannot be covered by it.
- **Stays opaque:** the reading ground, the dock, code surfaces (`--osio-code-bg`), phones.
- Reduced transparency, forced colours and more contrast restore every ground and filter;
  reduced motion and a chosen press feedback turn the press light off.
- **Refraction** (the "distortion" request) is built later, dark behind `data-lens`, and ships
  only past its own gates (G-17–G-27).

## Alternatives considered

- **On by default for everyone who never picked a Surface, existing users included**: blocked.
  "Cumulate those effects on all themes" asks for reach, not for moving people who did not
  choose; the choice cannot be told apart from the preset default (above). Recorded in
  `.out-of-scope/liquid-glass-default-on-for-existing-users.md` with the words that reopen it.
- **A backdrop blur on the card and the tab strip**: lost. The see-through chrome needs no
  blur once the canvas is soft, and a blurred ancestor becomes the backdrop root of the menus
  inside it (0103, D5).
- **A body-level press light that follows the pointer**: lost. It paints the unclipped rect
  of a control inside a scroller and can sit over a files frame (G-9).
- **Pinned launcher labels with their own blur**: lost. Nested blur shows bands.

## Amendments to 0103

- LG10: the material's floating blur is its own constant (`blur(28px)` with the squeeze) in
  `liquid-glass-surfaces.css`; Frosted and Glass keep `blur(20px)`. With both attributes set the
  material wins and still blurs once (browser test `liquidGlass.spec.mjs`).
- LG13 / D6: translucent panes and chrome are built. The probe ran on the packaged Linux app,
  not a Mac test copy (see As built).
- LG15: measured on scrolling (CPU four times slower) and on a menu opening, at DPR 1 and 2.
  A scroll frame lasts whole display frames, so its p95 moves in 16.7 ms steps (+25 % at
  66.7 ms) and two runs of one build swapped which look took the step. The scroll is judged on
  mean frame time at 1.10×, its p95 within one display frame; the menu on median and p95 at 1.10×.
- LG16: the floors hold (floating ≥ 60 % light / ≥ 70 % dark). The model now composites the
  canvas lights, the squeeze and the press light, over 13 palettes and every shipped theme.

## Consequences

- Conditions G-1–G-40 are the acceptance criteria (devil record `liquid-glass-2-verdict`).
- One sheet holds everything see-through (`liquid-glass-surfaces.css`), with an allowlist test;
  the other two material sheets stay paint-only and inset-only.
- A new floating element, outer shadow or elevation near a pane or the sidebar card can still
  disarm the files frames; `filesFrameVisibility.spec.mjs` and the desktop probe catch it.

## As built (2026-12-14, osionos `feat/liquid-glass-2`)

- **Gates (osionos develop `a0c6e3ca1`).** quality, typecheck and lint exit 0; canvas-all
  8227/8227. Full e2e on the first rebase: 1524 passed; its failures were the visual specs, which
  only CI judges, two specs that had a stale expectation (a menu label read the muted ink at the
  root, a phone test with no pane to frame; both fixed), and two that passed alone
  (columnEnterAndBlockChrome, blockStyleParity). The touched specs then passed 90/90 at 3 workers.
- **Unit.** 136 tests in the touched files pass. Seven deliberate CSS breakages (chrome tint
  30 %, press light lightness .6, squeeze dropped, a blur or an outer shadow on the card, a
  missing solid fallback twice) each fail them.
- **Entry CSS (LG17).** Material sheets 2,350 → 3,378 B gzip minified (+1,028 B,
  measured before the launcher's glow and radius were dropped).
- **Speed (LG15, G-28).** `tests/e2e/perf/liquidGlass.perf.spec.mjs`, headless Chromium,
  software compositing, each look's better of two alternating runs:

  | case | base | Liquid Glass |
  |---|---|---|
  | scroll, CPU 4×, DPR 1: mean / p95 | solid 35.6 / 66.7 ms | 35.6 / 66.8 ms |
  | scroll, CPU 4×, DPR 2: mean / p95 | solid 43.1 / 83.4 ms | 43.6 / 83.3 ms |
  | menu open, DPR 1: median / p95 | Frosted 27.2 / 29.3 ms | 27.1 / 30.9 ms |
  | menu open, DPR 2: median / p95 | Frosted 29.8 / 33.5 ms | 28.7 / 29.9 ms |

  The menu runs at full CPU: slowed four times, Playwright's stability checks around each click
  outlasted the 5-minute budget.
- **Files bundle (LF7).** The first material writer imported the feature flags, which pulled
  `@osionos/feature-flags` into the `app://files` build (files-bundle-bans failed). The writer
  now imports nothing; themeApply.ts hands it the themes-on/safe-mode check, so the files frame,
  which never loads themeApply, writes no material. The check is handed in without a write: a
  write at module load would drop the attribute index.html painted for one frame.
- **Files frames (U1, U2).** Packaged Linux app 0.6.29 with this CSS injected (card measured at
  55 % alpha): folder tree and file tab frames `isVisible` true, and both panes after Split
  right; a shadow cast over them turns both false. With the OS forced to the opposite colour
  scheme the frames keep the app's scheme, and the card shows through the tree frame with no
  opaque block. Not run on a Mac test copy; the disk-saves smoke was not run.

## Amendment: thinner chrome, the bottom panel (2026-12-14, osionos `1ef40b0b5`, ASAP Local 0.6.35)

On 0.6.33 the owner saw "just a beautiful background", then asked: "all panels should be liquid
glass when liquid glass is on.. the search bar too. there should be some transparency you know
with a color".

- The chrome tint goes from 55 % / 52 % to 30 % light / 35 % dark. Secondary text on glass is
  lifted 45 % (muted) and 70 % (subtle) towards the primary; that lift is what allows the thin
  tint. Sweeping tint against lift over every palette and shipped theme, these are the least
  tints that keep 4.5:1 (worst 4.59 light, 4.54 dark). At 0 % the lights alone leave secondary
  text at 3.9:1, so thinner needs weaker lights, not more lift.
- The bottom panel's header turns to glass over the theme's own code header colour, with its
  secondary code text lifted the same way. The terminal keeps its code ground from 2.25rem down
  (G-6 holds: the code ground is never mixed with transparent).
- Unchanged: no blur on chrome, no outer shadow, the reading ground opaque. A lower alpha on the
  same grounds changes neither scroll cost nor the frames' `isVisible` (filesFrameVisibility
  passes). The cost is hierarchy: muted and subtle text sit closer to the primary on glass.
- Evidence: canvas-all 8228/8228; 117 e2e at 3 workers; on beta the card reads
  `color(srgb 1 1 1 / 0.3)` light and `/ 0.35` dark.
