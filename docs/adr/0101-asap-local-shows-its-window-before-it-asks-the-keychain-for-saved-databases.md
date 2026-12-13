# 0101. ASAP Local shows its window before it asks the keychain for saved databases

- Status: accepted
- Date: 2026-12-13
- Deciders: devil (ruling mac-keychain-launch, 2026-12-13; conditions KA1–KA9, KB1–KB16);
  the desktop builder lives with it.

## Context

- On the Mac, after each update no window appeared until a keychain prompt was answered,
  and a "Deny" ended the launch (`apps/osionos-electron/main.js`, `app.whenReady`; F2).
- The build is signed ad hoc: each build has a new code identity, so the prompt returns
  on every update (devil ruling 2026-12-13, mac-keychain-launch).
- `safeStorage.decryptString` is synchronous and ran before `createWindow()`; the one
  startup read runs only when `mounts.json` exists
  (`apps/osionos-electron/desktop-seal.js`, `sealedFiles.read`; ruling F1).

## Decision

A′, built with this ADR: the window first, then the one keychain read.

- `createWindow()` runs before any keychain call; `app.exit(1)` remains only for registry
  failures (`apps/osionos-electron/main.js`, `app.whenReady` boot; KA1–KA3).
- `openAfterWindow` starts the read 100 ms after "show" (15 s fallback); the read is
  `open()` → `databases.records()` (`apps/osionos-electron/desktop-files-edition.js`,
  `openAfterWindow`, `startRouter`, `startFilesEdition`).
- Routes that need the sealed files await that read (`whenReady`); a refusal answers HTTP
  503 `{"error":"locked"}` (`apps/osionos-electron/native/localApi.mjs`, `createLocalApi`).
- A refusal is remembered for the process: one prompt per launch, no loop, nothing written
  while locked (`apps/osionos-electron/desktop-seal.js`, `sealedFiles.read`; KA4). The
  databases window shows the message and disables its form
  (`apps/osionos-electron/desktop-mounts-window.js`, `createMountsWindow`;
  `apps/osionos-electron/mounts.js`, list handler).
- The saved AI provider key is kept when the keychain refuses: `current()` tells absent
  from unreadable, `status()` reports `locked: true`, `save`/`clear` answer HTTP 423
  without writing (`apps/osionos-electron/native/aiProvider.mjs`, `createAiProvider`; KA6).

B, not built yet: a stable self-signed identity so updates stop asking. Allowed only after
A′ ships and the hand-run Mac spike passes; until then BLOCKED by U3–U6. Conditions (ruling):

- KB1: hand-run Mac spike first — two builds, one cert, DR pins the leaf hash, Always Allow
  on build 1 opens build 2 with no prompt; record Gatekeeper (U10) and TCC (U11).
- KB2: test an already-expired cert (U6); if it breaks launch, validity runs to 2049+.
- KB3: the DR pins a hash, never a CN; CI asserts `codesign -d -r-` equals a pinned string.
- KB4: p12 secrets in a GitHub Environment; only the macOS leg, `develop`/dispatch, uses them.
- KB5: no `pull_request`/`pull_request_target`/`workflow_run` trigger while referenced; CI gate.
- KB6: `CSC_LINK`/`CSC_KEY_PASSWORD` on GitHub-hosted runners only; no secret echo in logs.
- KB7: decoded p12 under `$RUNNER_TEMP`; `if: always()` deletes it and the temp keychain.
- KB8: cert trust goes to the temporary keychain or user domain only, never System.
- KB9: missing secret fails the job on `Univers42/asap`; publish refuses an unpinned DR.
- KB10: sign router + node-pty binaries too; `codesign --verify --deep --strict`, smokes green.
- KB11: 0600 p12 + passphrase copy under groot `secrets/`, backed up; loss forces rotation.
- KB12: `fr.trackbinocle.osionos` / `osionos` frozen; rebrand needs its own ruling (F11).
- KB13: runbook: new leaf costs one prompt; remove old entry; re-issue after leak; no revocation.
- KB14: release notes: self-signed, not Apple-verified; the grant survives updates.
- KB15: Mac switch-over test: same sealed files decrypt after one Allow, none rewritten.
- KB16: this ADR is owed before the CI change merges.

## Alternatives considered

- **C, plain 0600 files on unsigned Mac builds: BLOCK.** Any user-level process reads every
  DB password with no prompt, backups keep unrecallable plain copies, and it falsifies the
  public keychain claim (ruling C, F10). See `.out-of-scope/plaintext-credentials-on-unsigned-mac.md`.
- **D, document "Always Allow": PROCEED as a release-note line, never as the fix.** It does
  not address "no window" (ruling D).

## Consequences

- Until B ships, the owner sees one prompt per update. A Deny leaves the workspace open and
  the databases locked until the app is quit and reopened; retry is the owner's action, not
  a loop (KA4; `apps/osionos-electron/desktop-seal.js`, `LOCKED_MESSAGE`).
- Release gates, not passed checks: KA8, the Mac install-over test (window before prompt,
  Allow, Deny with `mounts.json` unchanged, Cancel → relaunch → Allow), and KA9, the
  three-OS CI tour with Linux `basic_text` unchanged.
- Not covered (ruling unknowns U1–U11): async decrypt off-thread and sync-blob compat,
  self-signed DR form, runner trust, hardened runtime, expired-leaf validation,
  `isEncryptionAvailable` after Deny, new-key creation on a missing item, its own prompt,
  Gatekeeper parity, TCC survival.
- Caveat: the 100 ms after "show" is a fixed delay, not a paint ack; a slow GPU can show the
  prompt before the first frame (`apps/osionos-electron/desktop-files-edition.js`,
  `openAfterWindow`).
- Caveat: the 15 s fallback is arbitrary; a longer stall prompts over an unshown window,
  and a hung renderer makes database requests wait up to 15 s (same file, `openAfterWindow`).
- Caveat: a damaged first sealed file reads as a locked keychain — the two cannot be told
  apart; nothing is written either way (`apps/osionos-electron/desktop-seal.js`,
  `sealedFiles.read`).
