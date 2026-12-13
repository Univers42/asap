# 0099. ASAP Local opens this computer's files as body tabs and saves them only from an armed, visible frame

- Status: accepted
- Date: 2026-12-13
- Deciders: devil (ruling `/mnt/storage/dlesieur/research/rulings/disk-file-tabs.md`); the desktop builder lives with it. Amends ADR 0098.

## Context

- One files frame is pinned per process: a second live frame gets 403 (`apps/osionos-electron/native/hostFsSessions.mjs:96-101`). So a clicked file replaces the Explorer view instead of opening a tab.
- Dead frames are already swept by `isLive` (`hostFsSessions.mjs:88-93`, `desktop-files-host.js:42,65`). The pin is not what frees a reloaded frame.
- The PICK cap is per session (`hostFsSessions.mjs:183-186`). There is no per-frame session cap, only 64 in total (`:103`).
- fs-save fsyncs the temp file (`R/packages/osionos-node/fs-save.mjs:42`) before rename (`:64`) or link (`:73`). The parent folder is not fsynced. `expect: 'any'` skips CAS (`:60`). Hash-then-rename is two awaited steps (`:19-20`).
- Unknown when this was written: whether IntersectionObserver v2 works inside an `app://files` subframe in Electron (U4), and whether LF1–LF4 have passed their packaged smoke.

## Decision

- Any frame that `filesFrameKey` accepts may hold sessions. The caps are 16 live frame keys, 4 sessions per key, and 64 in total.
- Folder dialogs and edit confirms share one process-wide limiter.
- A clicked file opens a `machine-file` tab whose pane is another frame at exactly `app://files/index.html`, driven by the existing OPEN message.
- `write` is the only write op. It needs the root's `allowEdits` flag, which only a native main-drawn box sets. That box defaults to "Keep read-only" and is both R4's opt-in and LF13's first-write confirm.
- Main forces CAS and serialises saves per file.
- The frame accepts edits and saves only after a trusted click inside it while IntersectionObserver v2 reports it visible. It disarms on blur. Conditions LF28–LF38.

## Alternatives considered

- **Keep the pin and show files in the sidebar**: the owner rejected this on 2026-12-13. Every other file and page opens in the body.
- **Accept hidden-frame keystroke steering as a residual**: the 2026-12-11 residual rested on the owner seeing the one buffer. A hidden frame's buffer is fresh from disk, so CAS passes and the overwrite is silent.
- **The checkbox in the folder dialog (R4)**: `showOpenDialog` has no checkbox on macOS, and grants made before the checkbox existed could never opt in.
- **Fork fs-save to fsync the parent folder**: LF10 forbids forking. The fix belongs upstream in the Connector source.

## Consequences

- Residual: a power loss within the filesystem commit interval after a save can bring back the old content or lose a new file. It can never truncate one. The upgrade path is a parent-folder `sync()` in the Connector's fs-save.
- The owner clicks into a file editor before typing. That is the cost of LF31.
- `mkdir`, `rename` and `delete` stay ReadOnly. Wiring any of them brings LF13's destructive boxes back and needs a re-rule.
- B ships only after the three-frame packaged smoke (LF38) is green.
