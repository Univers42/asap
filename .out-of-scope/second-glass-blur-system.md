# A second glass/blur system beside `data-surface` is out of scope

- Decided: 2026-12-13 · by devil (ADR 0103)
- Holds while: osionos `surface.css` still owns the frosted/glass overlay blur, aurora and translucent card

## The concept

A new material, such as "liquid glass", gets its own stylesheet keyed on its own attribute
(`:root[data-material="liquid-glass"]`). That stylesheet has its own `backdrop-filter`
constants, translucent fills and fallbacks, written beside the existing appearance surface
axis.

## Why not

- The surface axis already does this. `data-surface="frosted"/"glass"` blurs overlays with
  `blur(20px) saturate(1.6)` under `@supports`, with reduced-transparency and forced-colours
  fallbacks (`apps/osionos/app/src/app/styles/surface.css:64-79`). It also paints the aurora on
  `[data-osio-shell]` (`:89-112`) and the translucent sidebar card with no backdrop-filter
  (`:117-140`).
- With two systems and both attributes set, blurs stack. A nested `backdrop-filter` becomes
  the backdrop root, so a non-portaled menu inside a blurred strip blurs only the strip.
- Each extra blurred layer is another chance for IOv2 occlusion of a files frame
  (`shell.css:261-262`, groot ADR 0099 LF31).
- A new material extends the existing selectors instead, for example
  `:is([data-surface="glass"], [data-material="liquid-glass"])`, with one blur constant and a
  written precedence.
- The answer changes only if a material needs a rendering pipeline that `surface.css` cannot
  express. An SVG displacement filter (refraction) is one example. You would notice because its
  ruling names a property `surface.css` has no rule for.

## Prior requests

- 2026-12-13 (builder plan D5, liquid glass theme): material CSS under
  `:root[data-material="liquid-glass"]` with its own fallbacks.

## Reopen when

A material needs a filter pipeline that the surface selectors cannot carry, such as SVG
refraction. That gets its own devil ruling. A second copy of the existing blur does not reopen
this.
