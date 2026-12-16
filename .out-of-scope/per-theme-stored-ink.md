# Storing a whiteboard stroke in the ink of the theme it was drawn under is out of scope

- Decided: 2026-12-16 · by devil (`docs/adr/DRAFT-board-dark-ink-ruling.md`, option E)
- Holds while: a board can be opened under a light and a dark theme

## The concept

Keep choosing the stored stroke colour from the current theme's ink (`#1e1e1e` on light, `#f8f9fa` or the
host's ink on dark) and draw it as stored.

## Why not

It is the behaviour shipped up to 0.6.99 and the cause of the defect: over the 28 themes, a rectangle drawn
under a light theme measured 1.01–1.14 contrast against the paper of 11 dark themes.

## What would change the answer

Boards that never move between light and dark themes.
