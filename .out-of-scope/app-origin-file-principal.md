# The app page as a file principal is out of scope

> **Concept:** the main app page (`app://osionos`) reads or writes local files directly (fs IPC or `/api/fs` on the app origin).
> **Refused:** 2026-11-01 (editor-on-disk verdict E1), re-refused 2026-12-11 (ADR 0098).
> **Why:** the page renders shared pages, AI output and third-party embeds, so one injection becomes RW on the owner's folders.
> **What would have to change:** the app page renders no content it did not author and loads no remote script, **or** a per-operation native confirm on every read and write becomes acceptable UX.
