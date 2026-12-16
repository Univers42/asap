# A CSS filter on the whiteboard canvas for dark themes is out of scope

- Decided: 2026-12-16 · by devil (`docs/adr/DRAFT-board-dark-ink-ruling.md`, option B)
- Holds while: the canvas draws pictures, the paper, the selection and peer colours on the same surface as the shapes

## The concept

Put `filter: invert(93%) hue-rotate(180deg)` on the board's canvas under a dark theme, so a stroke stored for a
light paper reads on a dark one without an engine change.

## Why not

- It filters everything the canvas draws: pictures come out as negatives (`wasm/paint.rs:126-140` draws them
  unfiltered), and the paper, selection and peer colours are inverted with the shapes.
- `invert(93%)` maps each channel onto [0.07, 0.93], so a host paper outside that range cannot be reached by
  inverting it in advance.

## What would change the answer

A CSS filter that can exclude pictures and reach any paper colour exactly.
