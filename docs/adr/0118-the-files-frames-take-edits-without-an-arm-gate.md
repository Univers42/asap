# 0118. The files frames take edits without an arm gate

- Status: accepted
- Supersedes in part ADR 0099 (LF31/LF60/LF64, the arm gate) and ADR 0115 (the arm half: FP19's
  focus check, the U2/U3 measurements).
- Date: 2026-12-15
- Deciders: the owner (2026-12-15: "the UX is important sometimes more than the direct
  security"), ruled as arm-gate-retired.

## Context

- The owner, 2026-12-15: "each time I want to write into a file it blocks intermittently and i
  have to reload or always ask to put in edit mode … the UX is important sometimes more than the
  direct security. We cannot ask to the user if they want systematically to edit from any system."
- A file tab was Monaco `readOnly` until a trusted press while IntersectionObserver v2 said the
  frame was unobscured (editor-client `src/editor-client/editorArm.ts`, `armGate.ts:23-27`), and
  dropped back on blur, on any `isVisible=false` report, on a page message, on another file
  (`editorArm.ts:58-95`).
- IOv2 `isVisible` reads false under a neighbour's box-shadow, a 1 px overlap, or an ancestor with
  opacity/filter/transform (`armGate.ts:5-7`; measured on 0.6.21, ADR 0103:53-54, ADR 0108:32-33).
  The glass kit puts filters, transforms (swell) and shadows on the chrome, and toasts/tooltips
  cover panes. Each one disarmed; a press under it did not arm.
- The tree, Source Control and Tasks held their actions on the same gate ("Click in the Explorer
  first").
- Main's FP19 plumbing served that gate: `createWindowFocus` and its focus listener
  (`apps/osionos-electron/desktop-files-host.js:190-220`, wired at `:281`), the `windowFocus` dep
  and op branch (`native/hostFsSessions.mjs:64-65,259`) and the op's shape
  (`native/hostFsApi.mjs:67`). The frames no longer call it, so it is dead code here.

## Decision

- Delete the arm gate. A file tab is read-only only when the OS says so (`useOsReadOnly`) or the
  folder's edits are off (Make read-only). Typing, paste, drop and save work with no press.
- Tree rename/delete/move/drag/paste, SCM stage/commit and Run Task no longer wait for an arm.
- Main's `windowFocus` op (FP19) goes with it: `createWindowFocus`, the sessions' dep and branch
  and the API's shape line are removed; a request with `op: "windowFocus"` is refused like any
  unknown op (400 shape).
- The packaged smokes follow: `test/smoke/disk-arm-smoke.mjs` (which existed only for the gate)
  is deleted with its launch in `files-smoke.mjs`; `machines-steps-arm.mjs` now asserts the keys
  land — a machine file tab takes typing with no press, under a cover and after a blur, and saves.
  The FP19 unit cases are deleted; `host-fs-api.test.js` asserts the refusal.

## Consequences

What still protects the owner (unchanged):

- OS permissions: `access(W_OK)` before every save (FP1–FP24), the machine chain rule (MW6,
  ADR 0116) and Make private…, `.git` refusal, saves only inside an added folder.
- Main's own native boxes, which the page cannot click: sensitive files (LF37, `.bashrc`,
  `.ssh/`…, once per session), Run Task (with remember), commit, Allow edits after Make
  read-only, Make writable…, Make private….
- The page still cannot script a files frame (cross-origin `app://files`).

Risk accepted (named): a compromised app page (XSS in the osionos client) can now hide a files
frame and move focus into it, so keys the person meant for the page land in a file of an added
folder; or overlay the tree and turn a click into a rename/move/delete there. It cannot choose
the text, cannot reach `.git`, a sensitive file or a command without main's native box, and
cannot pass the OS permissions. Before this ruling that attack needed a clickjack under IOv2,
which the gate's own false negatives already made the owner work around by reloading.

Scores (1-5, 5 worst): blast 2 (added folders only) · reversibility 2 (revert the commit;
git/undo for file text) · cost on failure 3 (corrupted non-sensitive file) · confidence 2 (cause
measured). Verdict: PROCEED-WITH-CONDITIONS.

Conditions:

- C1 Saved text is only text the person changed: a buffer change the frame makes itself (load,
  "Take the disk's version", reload after an outside change) is never saved by itself.
- C2 OS read-only still locks the editor with its message, and a save to a read-only file still
  answers ReadOnly (FP rows unchanged).
- C3 Keyboard-only use works: Tab into the tree, F2/Delete with no pointer (accessibility).
- C4 Measured on the packaged app on Linux and the Mac: open a file, type with no click after
  opening from the tree, type with a toast and a glass hover over the pane, Alt+Tab away and back
  and type; each lands and saves.
- C5 New groot ADR records this; ADR 0099/0115 get "superseded in part by".
