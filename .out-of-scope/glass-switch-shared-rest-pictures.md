# Shared pictures for resting glass switches are out of scope

- Decided: 2026-12-14 · by devil (ADR 0110, re-ruling of S-15(a))
- Holds while: a page of 40 glass switches turns to glass with no long animation frame the CSS
  switch lacks, and no frame marks a switch painted in a state it is not in

## The concept

Switches at rest with the same size, device pixel ratio, state and colours show identical
pixels. One rendered picture per such key would be copied 2D to 2D into every matching canvas.
A runtime view would be made only on hover, focus or press. The cost would then grow with the
number of distinct keys, not the number of switches.

## Why not

- It fixes a cost seen mainly on software WebGL. There, 40 switches paint in 95 ms median and
  111 ms p95, a few per frame, with the CSS switch showing until each one turns.
- It adds two ways to show the wrong state:
  - a shared picture gone stale after a theme or device-pixel-ratio change;
  - a first click on a switch that has no view yet.
- Fact that would change the answer: a hardware-GPU run of the 40-switch fixture showing a long
  animation frame over 50 ms that the CSS run lacks.

## Prior requests

- 2026-12-14 (glass switch plan, option B).

## Seen since

- 2026-12-14, one 72.7 ms frame on ANGLE OpenGL (RX 6600), at load average 46 from other gates on
  the host. Three repeats on a quieter machine, Vulkan and OpenGL, had none (ADR 0110). A repeat
  under normal load that shows the frame again meets the reopen fact.

## Reopen when

A hardware-GPU run of the 40-switch fixture, on a machine not running other gates, has a long
animation frame over 50 ms that the CSS run lacks.
