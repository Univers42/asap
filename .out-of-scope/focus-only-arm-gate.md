# A file editor that arms on focus without a press is out of scope

- Decided: 2026-12-15 · by devil (ruling /mnt/storage/dlesieur/research/rulings/os-permissions.md, P3)
- Holds while: the app://osionos page can focus a file frame and choose its file and line by message
  (`EDITOR_OPEN`, `EDITOR_REVEAL_LINE`), and that page is treated as possibly compromised (LF31).

## The concept

Let an app://files editor frame take keystrokes when it is visible to IOv2 and its window has focus. No trusted
pointerdown in the frame would be needed.

## Why not

- Focus is not presence: the page can move focus into the frame (`armGate.ts:1-4`).
- The page also picks the file. Any of up to 200 persisted keys works (`fileKeys.ts:7`,
  `editorFrameProtocol.ts:132`).
- It picks the caret too: `fileReveal.ts:30-41` sets the position and focuses Monaco.
- The page can then ask the owner for ⌘A then Delete, or for a paste, and autosave writes it to disk 1.2 s later
  (`useMonacoEditor.ts:21`).
- A "pending keydown" disarm does not help, because the page solicits keys between focus moves.

The clicks the owner actually loses (first click, Cmd+Tab, a toast) are removed by suspending an existing arm
instead (FP17–FP21).

Reopen when either of these becomes true:
- Chromium or Electron tells the frame whether a focus change came from a user gesture, and the page's
  reveal/open messages stop moving focus;
- the page stops being treated as possibly compromised.

The measurement of U1 (whether the page can write the clipboard) goes with any reopening.

See also: disk-file-tabs.md LF31/LF38, machines-writes.md MW42, docs/adr/DRAFT-os-permissions-ruling.md.
