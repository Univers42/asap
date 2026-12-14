# 0110. Under Liquid Glass a switch is drawn as the liquid-glass library's Switch

- Status: accepted. Devil verdict PROCEED-WITH-CONDITIONS, 2026-12-14: conditions S-1–S-22, with
  S-15(a) re-ruled the same day.
- Date: 2026-12-14
- Builds on: 0108 (the Liquid Glass material)
- Deciders: devil (ruling); osionos owner (request below); builder

## Context

The owner, 2026-12-14, on the Liquid Glass look: "look at the button toggle we should use the
style of the library you know with the liquid glass effect.. right now we have a plain toggle
button this is not what we want at all.. use more components from the library."

"The library" is Univers42/liquid-glass (MIT). Its Switch draws a frosted pill knob on a track and
turns it into a clear, refracting lens while it moves. It does this with a WebGL2 renderer: one
shared context, and one 2D canvas per control that receives copies. Under 0108, osionos's Toggle
was a CSS track and a round knob.

## Decision

Under the Liquid Glass material, a lazily loaded painter draws the library's Switch on a canvas
inside Toggle's own button (osionos-ui `81728b8`, osionos `494d739a2`).

- **What stays Toggle's:** role, aria, keyboard, click, the box, and the focus outline. The canvas
  takes no pointer events. It sits at z-index -1 inside an `isolate` button, so the app-wide
  `:focus-visible` outline paints above it. As a plain positioned layer, it had darkened that
  outline from 152 to 139 on the outline's grey.
- **The CSS switch is the fallback, kept truthful.** The painter marks the button
  `data-glass-painted="on"` or `"off"` with the state its last copied frame shows. It does this in
  the renderer's own callback, right after the copy. It removes the mark in the same commit that
  changes the switch's state. The CSS track and knob hide only while the mark matches
  `aria-checked`, and the canvas is hidden otherwise. So a renderer that is missing, lost, late,
  refused or behind leaves a CSS switch showing the right state. A lost context also clears every
  canvas: the library kept the last picture.
- **When it is used:** only under the material. Reduced transparency, forced colours and more
  contrast keep the CSS switch. Past 40 glass switches on a page, the rest keep it too. The
  painter's chunk is never fetched without the material, and the files edition's editor bundle
  bans it.
- **Colours come from the theme tokens:** track `--osio-toggle-off-bg`, fill `--osio-accent`,
  ground `--osio-bg-surface`, knob `--osio-accent-fg`. The library's white knob measured 1.04:1 on
  Mono dark's accent. The accent's foreground holds 4.5:1 or more on every palette and shipped
  theme (`tests/canvas/glass-switch.test.ts`).
- **The renderer is vendored unchanged** at `4fe6b2c`, except for four marked patches:
  - an `onPainted` callback;
  - a cleared canvas on a lost context;
  - an 8 ms per-frame budget for views that are only repainting;
  - imports from an extracted `engine.ts` (4 symbols).

  `packages/osionos-ui/src/glass/vendor/README.md` lists the patches.
- **Not under 0108's lens gates.** The lens refracts only the switch's own drawn layers, never the
  page behind it, so it is not under G-17–G-27 (`data-lens`). It has its own gates S-1–S-22
  instead.

## Measured

`tests/e2e/perf/glassSwitch.perf.spec.mjs`, run on a production build in headless Chromium with
software WebGL2 (SwiftShader). Each look is alternated sample by sample, 20 samples per run, two
runs, judged on the better one.

| case | CSS switch | glass |
|---|---|---|
| Privacy section shown, p95 | 30.3 ms | 47.5 ms (limit: CSS + 20) |
| 40 switches all painted, median / p95 | 26.4 / 27.9 ms | 94.9 / 110.6 ms (limit 150 / 200) |
| click to painted frame, p95 | 31.2 ms | 31.7 ms |
| 120 pointer moves and a scroll, frame p95 | – | 16.8 ms |
| idle 2 s, animation frames / canvas copies | 0 / 0 | 0 / 0 |
| long animation frames over 50 ms | none | none |

- **Footprint:** the entry chunk grows 916 B gzip (110,927 → 111,843 B). The canvas costs 21.9 KB
  of backing store per glass switch. JS heap per switch moved between 13 KB and 151 KB across runs,
  so it is not a usable figure.
- **Hardware GPU, a separate harness (re-ruling 6).** Host Chrome on an AMD RX 6600 (ANGLE Vulkan
  and ANGLE OpenGL), on the same build, 40 switches:
  - On a quiet machine, all painted in 50–67 ms median and 69–94 ms p95, against about 17 ms for
    the CSS switch, with no long frame in three runs.
  - At load average 46 (other gates running on the host), 134–150 ms median and 183–184 ms p95,
    and one 72.7 ms frame on the OpenGL backend.
  - A GPU is not faster here than SwiftShader: each switch's copy out of the WebGL canvas makes the
    GPU wait.

## Re-ruling of S-15(a)

On SwiftShader, painting all 40 switches cannot come within 20 ms of the CSS switch. The cause is
the renderer itself, not the glue: software raster plus one canvas copy per switch. Before the
render budget, it took 90 ms at p95 and made a 75 ms frame. The devil re-ruled the 40-switch case:
- it is judged on no long frame;
- on every frame telling the truth: zero frames where a switch is marked painted in a state it is
  not in, checked on every animation frame, also with reduced motion and a click during the swap;
- on the whole swap: p95 200 ms, median 150 ms.

A section's switches keep the CSS + 20 ms limit. The two rejected alternatives:
- Shared pictures for resting switches: see `.out-of-scope/glass-switch-shared-rest-pictures.md`.
- A cap of 12: refused, because long lists such as the admin users panel would mix the two looks.

## Consequences

- **What the owner sees.** On a Liquid Glass account, every switch in the app is the library's.
  Existing accounts that never wore the material keep the CSS switch: beta,
  2026-12-14, gave 6/6 painted with matching marks on the first-visit look, and 0 canvases
  on a seeded account.
- **Seen while building, pre-existing and unchanged here.** On 20 of the token sets the off track
  against the knob is under 3:1. On 21, the off track against its ground is too. The CSS switch has
  the same colours.
- **Out of scope:**
  - notion-database-sys's own `ToggleSwitch` (S-21);
  - the library's Checkbox and RangeSlider, which run on this same renderer;
  - its Menu, Dropdown, Popover, Modal and Toast, which run on its separate engine and each need
    their own ruling.
