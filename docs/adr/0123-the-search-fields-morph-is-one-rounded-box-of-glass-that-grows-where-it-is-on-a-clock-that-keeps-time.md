# 0123. The search field's morph is one rounded box of glass that grows where it is, on a clock that keeps time

- Status: accepted. Devil verdict PROCEED-WITH-CONDITIONS, 2026-12-16 ("glass kit 5"): conditions
  K5-1–K5-12.
- Date: 2026-12-16
- Builds on: 0108 (the Liquid Glass material), 0110 (the library's own components)
- Deciders: devil (ruling); osionos owner (request below); builder

## Context

The owner, 2026-12-16: "I need more optimization and liquid polymorphic glass effect especially on
the search bar that is still not quite what we wanted.. when there is a transition of shape we want
to use the same technique of apple as they said in their documentation."

Apple's "Applying Liquid Glass to custom views" describes a shape change as one piece of glass
that keeps its identity while its geometry moves (`glassEffectID`, matched geometry), and a
material that appears with more than an opacity change. Filmed frame by frame on 0.6.89, the
launcher did four things that read otherwise:

- **A dome.** While it grew, the surface's ends were half circles as tall as it was. The
  launcher's surface is 500 px wide, so it passed through a dome, opening and closing.
- **A CSS edge, not the glass's.** The results panel was revealed by a clip of its own, timed on
  the content's fade. The glass was 80 % out when the clip was at 42 %, so the refracting rim was
  hidden for most of the opening.
- **Lifted out of the window.** The kit carried a morphing surface 60 px up; the field sits at the
  top of the window.
- **An empty field.** On the way back the content was gone at 0.12 s and the label returned at
  0.55 s.

A fifth was found while filming: the kit caps one frame's step of time at 1/30 s. Below 30 frames
a second every opening therefore played in slow motion. On software GL (about 15 frames a second)
a key took 2282 ms to show its results, where the springs ask for about 0.6 s.

## Decision

Five patches to the vendored kit (osionos-ui `c4aecb8`, recorded in `VENDOR.md` as P16–P20) and
one rule in the app (osionos `d7da55de3`).

- **P16, the clock keeps time.** A frame may step up to 1/10 s (`CLOCK.maxStep`). The kit's springs
  are solved exactly, so one long step lands where short ones would. Scope: the kit engine's two
  loops. The Switch and Slider renderer (`vendor/runtime.ts`) keeps its own 1/30 (K5-1).
- **P17, one rounded box.** The corner goes from the field's own to the panel's (`MORPH.round` 0),
  the surface is not carried up (`drop` 60 → 0) and the field is not thrown at a key (`kick` 8 → 0).
  The top edge holds still. A drop that is not made no longer keeps an arrived morph "moving".
- **P18, the label is back while the glass lands** (`labelBack` 0.3), and the close is quicker
  (`closeSpeed` 14 → 20) so it ends on the glass, under the popup slot's 600 ms ceiling.
- **P19, the kit publishes its box** on the content as `--glass-box-top/right/bottom/left/round`
  while it morphs, and removes them in the step that finds the morph at rest.
- **P20, clear glass first, the card once the content is in** (frost 0 / 0.05 → 0.15 / 0.75;
  `frostTo` is the content's own fade mark, K5-2).
- **The app cuts the panel to that box** (`launcher.css`). The old clip stays as the fallback for a
  frame with no box, and is what reduced motion shows.

Every value goes back to upstream's by its constant: `CLOCK.maxStep` 1/30; `round` 1, `drop` 60,
`kick` 8, `labelBack` 0, `closeSpeed` 14, frost 0 and 0.05 (K5-12).

## Measured

Linux, production build, software GL (`ide-gate.sh … e2e-perf`, logs kept under
`/mnt/storage/dlesieur/tmp/glass-k5/`):

| Measure | Before (`ebf5ba0c6`) | After |
|---|---|---|
| Launcher open p95, glass (cap 83 jolt draws, 17 typing draws) | 54.0 ms (worst run 61.2) | 50.5, 50.3, 55.2, 53.8 ms |
| GL draws in the jolt after an open | 73 | 20 |
| GL draws in a 10-key burst | 4 | 4 |
| Key echo p95 in the glass | 12.1, 11.0, 10.8 ms | 14.6, 12.3, 7.7, 11.3 ms |
| Key echo p95 in the plain look (same code both sides) | 13.7, 12.0, 15.8 ms | 9.4, 11.6, 4.9, 12.6 ms |
| Key echo the glass adds over the plain look (cap 5 ms) | −1.6, −1.0, −5.0 ms | +5.2, +0.7, +2.8, −1.3 ms |
| Title menu, first row at the session's first open (cap 300 ms) | 160 ms | 171 ms |
| File menu rows, first / last readable (median) | 111 / 219 ms | 111 / 187 ms |
| View menu rows, first / last readable (median) | 151 / 305 ms | 154 / 251 ms |
| Menu, dropdown, popover clickable p95, glass | 32.3, 30.9, 31.8 ms | 33.2, 31.7, 31.4 ms |
| Key to results fully in, median of 10 (software GL) | 2282 ms on the dev build at the 1/30 cap | 605 ms (worst 659) |
| Close, median of 10 (ceiling 600 ms) | cut at the ceiling | 441 ms (worst 466) |

Caveat: the key-echo line compares two looks' p95 of ten keys, and the plain look alone ranged
4.9–13.7 ms between runs of the same code, so the difference moves more between runs than the cap
it is judged against. One of four runs after the change missed it by 0.2 ms, on a low plain reading (9.4 ms). The glass's
own key echo is the same before and after (mean 11.3 and 11.5 ms), and on the Mac it is lower after.

The owner's Mac (Apple M6, Metal), an isolated test copy, 2026-12-16
(`desktop-look/launcher-timing.mjs`, `launcher-morph-pace.mjs`, artifacts under
`/mnt/storage/dlesieur/research/glass-k5/`):

| Measure | 0.6.92 | With this change |
|---|---|---|
| Launcher open p95, glass against plain + 20 ms (G4-29) | 27.4–31.5 ms, pass (12 runs) | 27.5–33.3 ms, pass (12 runs) |
| Key echo p95, glass, steady state (cap 50 ms), 8 runs each | 22.4–26.4 ms | 19.3–22.2 ms |
| Frame gaps while the field grows, 431 frames | not measured | median 16.7 ms, p95 17.6, worst 18.6, none over 25 |
| Key to the glass within 1 px of its place | not measured | 430 ms median, 446 worst |
| Close | not measured | 385 ms median, 398 worst |

Caveats: the copy is the 0.6.92 Mac package with this change's app code swapped in
(`desktop-look/mac-swap-asar.sh`; GitHub had no macOS runner), and the console was locked, with
frames still coming at 61 a second. Three of the first four key-echo runs on the new copy read 43,
33 and 77 ms; twelve later runs, steady and right after a fresh launch, did not reproduce them on
either copy. They were taken on a profile's first use and right after the copy had been
force-killed with three heavy pages open; that is a description, not a proven cause.

Tests: `tests/canvas/glass-morph.test.ts` (10: the patches, the values, one whole morph at 1/60 and
1/10 steps); `tests/e2e/functional/launcherMorph.spec.mjs` (7: the box and the cut on normal and
slow frames, the label, a reopen on the way in at two points, both reduced-motion paths);
`tests/e2e/perf/launcherMorph.perf.spec.mjs` (open and close times, ten rounds).

## Consequences

- The conditions of the ruling are the acceptance criteria: K5-1 (scope recorded), K5-2 (frost
  order), K5-3 (no box left at rest), K5-4 and K5-5 (corner and top edge), K5-6 (reopen on the way
  in), K5-7 (reduced motion), K5-8 (perf before and after), K5-9 (step independence), K5-10 (the
  close ends on the glass), K5-11 (the Mac measurement before a Mac package), K5-12 (rollback by
  constants).
- **What gets coarser.** With a longer step, the few eased values that are not springs take one
  coarser step on a late frame, and a linear countdown shorter than a late frame ends inside it.
  Nothing overshoots: they are bounded.
- **What this does not do.** It does not blend separate glass shapes into each other (Apple's
  container melt): tried on film, the kit's single corner radius gave pill "ears" at the top
  corners and the melt gave bulges. It does not change the Switch or the Slider. It does not make
  a stalled frame invisible: a frame later than 1/10 s still plays slow from there.
- **Kill criteria.** A perf cap breached, or a Mac open over the plain look's + 20 ms, or visible
  stutter on a GPU: revert P16 alone. Box variables left at rest after one fix: revert P19. If the
  owner still reads the film as "not Apple": stop tuning and rule on a new direction.

## Alternatives rejected

- **No cap on the step.** A one-second stall would skip a whole opening.
- **Keep the app's own clip.** It is the straight CSS edge the owner rejected.
- **`round` 0.25 or the kit's gooey melt.** Filmed; see "What this does not do".
