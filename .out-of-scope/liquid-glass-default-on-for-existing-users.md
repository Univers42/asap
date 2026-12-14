# Liquid Glass on by default for existing users is out of scope

- Decided: 2026-12-14 · by devil (Liquid Glass second pass, condition G6; ADR 0108)
- Holds while: a stored appearance cannot tell "picked Solid" from "never picked a Surface"

## The concept

Turn the Liquid Glass material on for everyone who never picked a Surface, not only for
browsers on their first visit (ADR 0103 D3′) and people who pick the Liquid Glass theme,
surface or preset.

## Why not

- The owner asked for the effect on all themes, which the Liquid Glass Surface option gives
  without moving anyone. Nobody asked to move people who did not choose.
- "Never picked" cannot be detected: `persistAppearance` writes the whole appearance object,
  and the Classic, Paper and Soft presets store `surface: "solid"`
  (osionos `src/shared/config/theme.ts`, `src/shared/config/stylePresets.ts`). A rule keyed on
  `surface` would move people who chose Solid on purpose.

## Prior requests

- 2026-12-14 (osionos owner): "cumulate those effect on all themes to make it truly feel
  premium". Read as reach, given by the Surface option.

## Reopen when

The owner says, in these words or plainly the same: "turn Liquid Glass on for everyone who never
picked a Surface, including existing users". Then also decide what a stored
`surface: "solid"` from a preset means, because the data cannot answer it.
