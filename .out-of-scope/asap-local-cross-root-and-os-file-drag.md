# A move across two roots, and a drag between the tree and Finder or Files, are out of scope

> **Concept:** In ASAP Local's "This computer" tree, a row is dragged onto another granted root to move it there, or a Finder or Files item is dragged onto the tree (or a row out of it) to copy or move the file.
> **Refused:** 2026-12-13 (devil, disk-file-tabs amendment E, ADR 0099).
> **Why:** A move inside one root is a single `rename`. It is reversible and needs one `allowEdits`. A move across roots is a copy plus a delete under two confinement scopes, and it is not atomic: a failure halfway leaves two copies or none. A drag in from the OS hands the renderer a file path through `webUtils.getPathForFile`, which is a new trust surface. A drag out needs a path or a `DownloadURL` flavour in dataTransfer, which is exactly the leak that LF62 removes.
> **What would have to change:** For a cross-root move, main gets an atomic move-or-refuse across roots that sit on one device, ruled with its own walk and box. For an OS drag, main, not the page, receives the dropped path through its own native drop handling, and it is checked against a granted root before any write.
