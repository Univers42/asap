# 0100. ASAP Local opens a "This computer" folder as a workspace of its .omd files, and writes nothing until a page is edited

- Status: accepted
- Date: 2026-12-13
- Deciders: devil (ruling `/mnt/storage/dlesieur/research/rulings/disk-file-tabs.md`, amendment C, LF39–LF48). The desktop builder has to live with it. Amends ADR 0098 (LF14) and ADR 0099.

## Context

- The owner asked for any `.omd` file under "This computer" to open as a page, with edits written back to that file (2026-12-13).
- Workspaces are already folders of `.omd` files served through the page API (`apps/osionos-electron/native/pageFiles.mjs`, `localApi.mjs:108-129`). Today a workspace can only be a new folder under `~/Documents/ASAP` (`localWorkspaces.mjs:36-46`).
- LF14 refuses any root that overlaps a workspace (`hostRoots.mjs:34-35`, re-checked at `:55-59`).
- The scan skips links (`workspaceFs.mjs:167-171`), and `resolveInside` refuses a link anywhere on a path (`:38-52`).
- Deleting a page trashes the folder of the same name next to it, and renaming a page renames that folder (`pageFiles.mjs:258-262`, `:178-180`).
- A save regenerates the Markdown body from blocks (`pageFiles.mjs:~150`).
- Unknown when this was written:
  - inotify limits on Linux for large trees (U5);
  - how many foreign `.omd` files pass the fidelity check (U6);
  - whether the LF38 packaged smoke passes.

## Decision

The files frame can offer "Open as workspace" for one of its roots. Main draws a native box whose default is Cancel. If the owner accepts, the folder is added to `workspaces.json` as `external`, keyed by its realpath.

- Only the page API writes its `.omd` files.
- The frame serves those `.omd` files read-only, so each file has one writer.
- Nothing is written at attach. An id is written the first time the app writes a page.
- A page whose Markdown does not survive the round trip opens read-only.
- Delete and rename refuse when the page's sibling folder holds anything that is not a page.
- Detach drops the record and touches no file.

## Alternatives considered

- **C1, one file in a hidden virtual workspace.** It would thread a hidden workspace through R's workspace list, sidebar, switcher, search and caches, and a lone file would have no watcher. More code, a wider blast radius in the renderer, and no smaller grant in practice.
- **Shared per-realpath queue for two writers.** It would join two CAS schemes (hostfs LF35/LF36 and pageFiles F2) for no user value. Keeping one writer per file removes the race.
- **Eager adopt, as for internal workspaces.** Attaching a repo with 500 id-less files would rewrite all 500 at once.
- **Lazy adopt with ids that change at first save.** Open tabs and links would break.

## Consequences

- `.omd` edits in that folder change the owner's files. Through the page API, the app page can now write `.omd` files there and trash them to the OS Trash. R2 is unchanged: the app page gets no raw path and no file of another type.
- Residual: an outside rename before the first app write gives the page a new id.
- Residual: a construct that both Markdown renders drop passes the LF43 check undetected.
- If U6 shows that most real files fail LF43, a codec change has to be re-ruled. The guard is not to be weakened.
- C ships after LF38 (a)+(b) and the LF47 Mac smoke.
