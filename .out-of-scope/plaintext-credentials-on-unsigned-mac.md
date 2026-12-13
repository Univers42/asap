# Plain-text secrets on an unsigned Mac build are out of scope

- Decided: 2026-12-13 · by devil (BLOCK, ruling mac-keychain-launch, option C)
- Holds while: the Mac edition stores database passwords and an AI key worth a prompt
  (the ruling's fact that would change the answer: a mac edition that stores no secret
  worth a prompt)

## The concept

When the Mac build is not signed by a stable identity, store the database passwords and
the AI provider key as plain 0600 files instead of keychain-sealed ones, so the update
prompt never appears. The fallback already exists: `sealedFiles.write` writes plain text
when the backend is not a real keychain (`apps/osionos-electron/desktop-seal.js`,
`sealedFiles`), and Linux already ships it as `basic_text`.

## Why not

- Any process running as the user reads every database password with no prompt; the
  keychain prompt is the only gate (ruling C, risk table).
- Plain-text copies land in Time Machine / iCloud backups and cannot be recalled
  (ruling C, reversibility 4).
- It falsifies the public claim "its password is kept in the system keychain"
  (ruling F10, `RELEASE-NOTES.md:29`).
- The prompt problem is fixed without this: A′ shows the window first, and B's stable
  self-signed identity ends the repeated prompt (ADR 0101).
- Plain-text mode stays the Linux `basic_text` fallback only (ruling C).

## Prior requests

- 2026-12-13 (ruling mac-keychain-launch): raised as option C, the smallest diff, because
  the fallback already exists and Linux ships it; verdict BLOCK.
- Related:
  `docs/adr/0101-asap-local-shows-its-window-before-it-asks-the-keychain-for-saved-databases.md`.

## Reopen when

A Mac edition stores no secret worth a prompt. To lift the BLOCK sooner, the ruling asks
for both: no owner has a sealed file in a backed-up location, and the DB passwords are
not worth a prompt. Neither holds today (F10, Time Machine).
