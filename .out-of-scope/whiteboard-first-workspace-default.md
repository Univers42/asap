# Creating boards in the "first workspace" by default is out of scope

- Decided: 2026-12-16 · by devil (ruling EB, `docs/adr/DRAFT-embedded-brain-board-ruling.md`)
- Holds while: ASAP Local has more than one workspace store and no stable workspace order

## The concept

When the whiteboard client creates a board without saying which workspace it is in, the
local API stores it in the first workspace. A read looks for the slug in every workspace and
returns the first match.

## Why not

- The board client never sends `workspaceId`
  (`osionos src/features/whiteboard/model/bridgeBoardApi.ts:80-81`: `createBoard` posts
  `{ title }` or `{ title, slug }`). So "first workspace" is a guess, and the guess depends on store order.
  Attaching or detaching a folder (ADR 0100) changes that order.
- A copied workspace folder carries the same `.whiteboards/<slug>.board.json`, so the same
  slug exists in two workspaces. A "first match" read then opens one user's copy and
  writes to it with the other's rev.
- The fix is EB17: a per-mount client passes the page's `workspaceId`, and a slug found in
  more than one workspace answers 409.

## Prior requests

- 2026-12-16 (owner, embedded brain + board plan, D2): optional `workspaceId`, default to
  the first workspace, reads search all of them.

## Reopen when

Only one workspace store can exist at a time, or slugs become unique across workspaces
because the store checks every workspace before it creates or adopts a board.
