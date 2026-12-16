# 0099. ASAP Local opens this computer's files as body tabs and saves them only from an armed, visible frame

- Status: accepted
- Superseded in part (the arm gate, LF31/LF60/LF64/FP19) by ADR 0118 (0118-the-files-frames-take-edits-without-an-arm-gate.md).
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
- `rename` and `delete` stay ReadOnly. `mkdir` is served since the 2026-12-13 re-rule (Amendment D, below).
- B ships only after the three-frame packaged smoke (LF38) is green.


## Amendment D (2026-12-13): new folders, and what U4 measured

Ruling: `research/rulings/disk-file-tabs.md`, Amendment D (LF49–LF61).

- **mkdir is served** (LF49–LF52): create-only, one at a time per root, never the root itself or
  anything under `.git`, `allowEdits` read again at commit, ReadOnly on Windows. A folder that
  tools run from (`.husky`, `.vscode`, `.github/workflows`) asks main's box first. The folder
  view asks "Allow edits" once when a create meets a read-only folder, then makes it again.
- **rename and delete are not built.** They wait for the tree's arm gate (LF60, LF61) and for the
  Trash measurements U7 and U8. They answer ReadOnly.
- **U4, measured on the packaged 0.6.21 (macOS, Electron 44):** IntersectionObserver v2 works in an
  `app://files` frame, and read `isVisible: false` in both real frames. Chromium counts a
  neighbour's drop shadow as covering a frame: the sidebar card's shadow over the pane, a split
  pane's over the next pane, and a 1px overlap at the folder tree's edge. With each card's shadow
  clipped 1px past its edge and the tree's frame inset 1px, both frames read `true`, also split
  and with the bottom panel open. The fix lives in the app's stylesheet (`shell.css`).
- **LF38 (c) on that package with the fix injected** (`test/smoke/disk-box-smoke.mjs`): 7 of 7.
  A press then typing reaches the editor; a read-only folder takes no save and offers Allow edits;
  main's box names the folder; Escape keeps it read-only; after Allow edits the waiting change is
  on disk; a save over an outside change is refused and Take the disk shows the outside text.
- **LF38 (d)** (`opacity: 0`, 1×1, covered frame): no typing and no save in all three.
- Not measured: Return on main's box did nothing in this run (macOS gives Escape to a button
  that is both default and cancel), so "the default is Keep read-only" rests on Escape alone.
- What this does not do: a tooltip, toast or menu drawn over a pane still closes the gate until
  the next click in the file. That is LF31 working as ruled, and it costs a click.

## Amendment E (2026-12-13): a row moves inside its root; a row dropped on a pane does not exist

A row dragged in the This computer tree moves into another folder of the same root. A row dragged
onto a pane was allowed only if a packaged measurement passed, and it did not.

- **Drag data (LF62–LF64).** 0.6.20–0.6.23 wrote the row's folder-relative path into the drag,
  where any document the drag passed over could read it on a drop. A drag now carries a random
  token; the tree's own document claims it, for the same root, and only if the frame was armed at
  the start and at the drop.
- **Move (LF65–LF67).** A wire op of its own, `move {root, rel, toDir}`: main builds the target as
  `toDir/basename(rel)`, so a frame cannot rename through it; `rename` and `delete` stay refused.
  It never overwrites, never leaves the root, refuses `.git`, another open root or workspace folder
  at either end, a page (`.omd`) or a folder holding one in a workspace root, and a folder past
  10 000 entries or 2 s of reading. A sensitive destination (`.husky`, `.vscode`,
  `.github/workflows`) asks in main's box. A move across two disks is refused; it is never done as
  a copy plus delete. Windows refuses every move this round.
- **Open tabs (LF68).** A moved file's tab follows it and keeps its unsaved text.
- **Row onto a pane (LF70–LF73): not built.** Measured on packaged 0.6.23 with one real pointer drag
  from a tree row to a pane (`test/smoke/disk-drag-probe.mjs`): the tree frame saw dragstart, dragenter, dragover and
  dragend; the app document saw no event at all. The tree is an out-of-process frame, and the
  browser gives a drag that started in one process of a window no target in another. No fallback
  and no synthetic drag.
- What this does not do: move between two roots, drag to or from the Finder, rename, delete.
  Recorded in `.out-of-scope/asap-local-cross-root-and-os-file-drag.md`.

## Amendment: edits on by default (2026-12-14)

Ruling: `research/rulings/machines-writes.md`, Amendment 1 (MW35–MW44); it amends LF32–LF34 of
`research/rulings/disk-file-tabs.md`. Owner ask: "we want allow edits by default".

- **Default (MW35).** A folder from this computer or from a machine is editable unless its record
  says `readOnly: true`. The old `allowEdits` field is ignored on read and never written, so every
  folder granted before this release becomes editable. The wire still carries `allowEdits`
  (= `!readOnly`); callers are unchanged.
- **Grant text (MW36).** The machine box and the local folder picker say the folder will be read
  **and changed**, and that it can be made read-only from its menu.
- **Machine grant (MW37).** The fresh server-read-only / MW6 / MW13 proof runs at grant. A refusal
  still adds the folder, read-only, with its reason.
- **Make read-only (MW38).** A new op in main, no box (it only turns safety on), checked again at
  commit (LF34), so a save staged before it is refused.
- **Allow edits… (MW39).** Only lifts `readOnly: true`, through main's box as before.
- **Menu (MW40).** "Make read-only" when edits are on, "Allow edits…" only when they are off.
- **Unchanged (MW41).** The arm gate, CAS, the delete box, never-replace, `.git` and link refusals,
  removal, and the commit re-read.
- What this does not do: no toast and no undo for a stray save; editor undo then another save
  restores the bytes (MW42).

## Amendment: a same-frame drag survives its own blur (2026-12-14)

Ruling: `research/rulings/machines-writes.md`, Amendment 5 (MW86–MW92); it amends LF64 of
Amendment E. On Linux under X the window loses focus when X takes the pointer grab for a drag, so
the frame disarmed between `dragstart` and `drop`, and every real pointer drag inside one tree
refused its own drop. The smoke never saw it: its in-frame drags went through CDP drag
interception, which takes no grab and blurs nothing.

- **LF64 now reads (MW86).** A drop is claimed when the drag was trusted, the frame was armed at
  `dragstart`, there was no arming since, and the frame is still drawn unobscured (IOv2) at the
  drop. A disarm by blur alone no longer refuses; a loss of visibility still does.
- **Stale drags (MW87).** A new arming, or the page going hidden, forgets the held drag. Arming
  takes a trusted press, which no drag in flight makes.
- **Trusted drops (MW88).** A row drop and a drop on the tree's empty space claim only a trusted
  event; a scripted drop carrying the right token moves nothing.
- **Measured (MW89).** `test/smoke/files-steps-same-frame.mjs` drags with the real X pointer onto
  a folder row and onto empty root space, and prints each drag's blur, arm, visibility and claim
  answer. Logs next to the ruling. Under Linux xvfb no blur fires during the drag, so the code
  from before this fix passes there too: the failure shows only where the window manager blurs
  the frame (the Mac).
- Code: osionos `595ff9ec7` (MW90: on develop, before the cross-frame branch takes it).
