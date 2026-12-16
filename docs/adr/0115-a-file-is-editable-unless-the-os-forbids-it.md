# 0115. A file is editable unless the OS forbids it, and an editor arm can be suspended but never created without a press

- Status: accepted
- Superseded in part (the arm gate, LF31/LF60/LF64/FP19) by ADR 0118 (0118-the-files-frames-take-edits-without-an-arm-gate.md).
- Date: 2026-12-15
- Deciders: devil (ruling /mnt/storage/dlesieur/research/rulings/os-permissions.md). The desktop builder, the
  Connector builder and the osionos editor-client builder live with it.

## Context

- The owner asked on 2026-12-15 for VS Code's model: files are editable unless the OS forbids it, and the
  protection comes from the system. The complaint is the "Click in the file to edit it." gate
  (`FileView.tsx:44-45`).
- A temp+rename save checks only the folder. Today it replaces 444 files, root-owned files and Mac ACL-deny
  files (proposal table, `os-permissions-proposal.md:13-19`).
- The page can steer what the frame shows and where focus goes.
  - It can focus a frame and choose the line: `EDITOR_REVEAL_LINE` leads to `fileReveal.ts:30-41`, which runs
    `setPosition`, `revealLineInCenter` and `focus()`.
  - It can choose the file: `EDITOR_OPEN` accepts any key (`editorFrameProtocol.ts:132`), and up to 200 keys
    persist (`fileKeys.ts:7`).
  - Autosave writes 1200 ms after an edit (`useMonacoEditor.ts:21`).
- The arm lives in the remounted Editor (`FileView.tsx:284`). `UNARMED` treats "not reported" the same as
  "false" (`armGate.ts:23-27`), so the first click after an open is lost while IOv2 waits its 100 ms delay.
- Main already knows whether the window has OS focus (`desktop-files-host.js:208`; WB40, LF29).
- Measured defects in the builder's diff 6ba50202:
  - `writePage` widens the mode: 600 becomes 664 (`workspaceFs.mjs:95-110`, no fchmod).
  - One id-less 0444 page makes `list()` throw EACCES (`pageFiles.mjs:94-107`).
  - The remote stat ignores the uid that the remote save refuses on (`remoteFsOps.mjs:84` against
    `remoteSave.mjs:87`).
  - `diskProvider.ts:99` hardcodes `readOnly: false`.

## Decision

- P1 PROCEED-WITH-CONDITIONS: an access(W_OK) check runs before the temp+rename on every save path, in one
  upstream copy.
- P2 PROCEED-WITH-CONDITIONS: the frame shows read-only before typing. Stat and save share one predicate per
  backend.
- P3 as proposed (an arm from IOv2-visible plus focus, with no press) is BLOCKED. Focus and line are under the
  page's control, so the owner's next keys write into a file of the page's choosing.
- The P3 variant is PROCEED-WITH-CONDITIONS, for the file editor only. LF31 still creates an arm only from a
  trusted pointerdown while visible.
  - Visibility is tracked at document level, as a tri-state that survives a remount.
  - An OS-confirmed window blur suspends the arm, and so does a cover while focus stays in the frame.
  - A resume restores the same arm.
  - A page message, an in-app focus change or a key during the suspension erases the arm.
  - ExplorerView, `nextArm`'s pointer rule, LF60/LF64/MW86 and WB33/WB40 stay unchanged.

## Alternatives

- Focus-only arm (proposal P3).
  - It would remove every click.
  - It would cost a silent overwrite: page focus, then REVEAL_LINE, then a solicited ⌘A Delete or paste, then
    autosave.
  - Rejected; see `.out-of-scope/focus-only-arm-gate.md`.
- Focus-only plus a "pending keydown" disarm (proposal :80-82). It catches nothing: the attack moves focus between
  keystrokes, and the page cannot honestly report its own keys.
- A main-relayed open ticket that arms on a tree open. This would remove the click after a tree open. It needs a
  ticket protocol bound to the frame and its own ruling (FP22). Not decided here.
- Keep LF31 as is. That costs the owner a click in three cases where no attacker is present. Rejected: the
  variant removes those clicks at a bounded cost.

## Consequences

- Conditions FP1–FP24 and smokes S1–S4 (Linux deb, macOS app, ssh machine, workspace page) are the acceptance
  criteria. They are listed in the ruling.
- 6ba50202 (local) and a3c46a999 (origin/cli/fsconn) do not merge, and the osionos pin does not move, until
  FP1–FP15 are green (FP9).
- The unknowns were measured on Electron 44.8.0 (research/rulings/os-permissions-measure*.{md,jsonl}):
  - U1: the page can write the clipboard with no gesture (Mac `pbpaste` read "probe"; Linux readback not
    measured, no xclip). It does not gate the variant; it keeps the focus-only arm closed.
  - U2: at the frame's blur main's `isFocused()` is false for an OS switch (Linux Xvfb 20/20, X11 8/8, Mac
    20/20) and true for an in-app move (10/10 each). Main handles its own window event before the frame's
    report on Mac (40/40, 0.22–0.62 ms). The X11 frame-blur order is mixed, hence one retry 50 ms later.
    Wayland is not measured (no Wayland session here); there an unconfirmed blur falls back to one click.
  - U3: the first IOv2 report comes 24–27 ms (p99) after observe and said visible 50/50, so FP17 alone
    keeps the opening click and FP18's latch is not built.
- Residuals:
  - A toast that covers the editor while the owner types still costs a click. The fix is placement.
  - access() is advisory between the check and the rename, and under root.
  - SFTP sees no group, ACL or immutable rules.
- LF31 is amended for the editor only: an arm can be suspended, and a resume restores the arm but never creates
  one.
