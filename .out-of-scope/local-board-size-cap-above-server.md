# A local board size cap above the server's (32 MiB) is out of scope

- Decided: 2026-12-16 · by devil (ruling EB, `docs/adr/DRAFT-embedded-brain-board-ruling.md`)
- Holds while: the board scene is parsed in the Electron main process and the server keeps 2 MiB

## The concept

In ASAP Local, accept board files up to 32 MiB, because a desktop app has more room than
the shared server. The 2 MiB server limit would not apply.

## Why not

- The server caps a scene at 2 MiB because "past 2 MiB a few concurrent saves OOM-kill"
  (`osionos scripts/bridge-whiteboard.mjs`, `MAX_SCENE_BYTES`, C621). The local API runs
  synchronously in the Electron main process, so a 32 MiB `JSON.parse` there stalls the
  whole app.
- At 20 000 pages, the files-edition smoke leaves about 75 MiB under the 800 MiB budget.
  One 32 MiB board parsed twice (read, then validate) takes most of that.
- A board made locally would also be refused once it reaches any server copy. Two limits
  for one format make a file that works in one edition and is lost in the other.
- The rule is EB19: one shared module holds the server's limits and `parseScene`.

## Prior requests

- 2026-12-16 (owner, embedded brain + board plan, D4): 32 MiB local cap.

## Reopen when

The server raises `MAX_SCENE_BYTES` and the shared module raises it with it, or board
parsing moves out of the main process and a measured RSS at 20k pages fits the budget.
