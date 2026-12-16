# A visible `Whiteboards/` folder in the workspace root is out of scope

- Decided: 2026-12-16 · by devil (ruling EB, `docs/adr/DRAFT-embedded-brain-board-ruling.md`)
- Holds while: a page's children live in the folder named after the page file

## The concept

In ASAP Local, keep each whiteboard as `<workspace>/Whiteboards/<slug>.board.json`, so the
user can see the boards in Finder or Explorer next to their pages, and the boards sync with
the workspace.

## Why not

- A page's children live in its file name minus `.omd` (`apps/osionos-electron/native/pageFiles.mjs:23`).
  `portableName("Whiteboards")` is `Whiteboards` (`workspaceFs.mjs:15`). So a page titled
  "Whiteboards" owns that folder: renaming the page moves every board, and trashing it
  orphans them.
- `.whiteboards/` gets the same sync and no collision. `portableName` strips leading dots,
  so no page can own it, and the walk skips dot-folders (`workspaceFs.mjs:205,233`).
- To change the answer, child folders would have to stop being derived from titles (for
  example, an id-named child folder), or a reserved-name rule would have to stop any page
  file or child folder from being named `Whiteboards`, with a test.

## Prior requests

- 2026-12-16 (owner, embedded brain + board plan, D1 option A): boards in `Whiteboards/`.

## Reopen when

`pageFiles.mjs` stops taking child folders from page file names, or a reserved-name rule
that blocks `Whiteboards` as a page name lands together with its test.
