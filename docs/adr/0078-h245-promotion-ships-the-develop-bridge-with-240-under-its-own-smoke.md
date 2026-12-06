# 0078. The H2/H4/H5 promotion ships the CI-green develop bridge, and #240 from-markdown gets its own smoke and rollback line

- Status: accepted
- Date: 2026-12-06
- Deciders: devil (ruling); whoever runs /mnt/storage/dlesieur/scratch/promote-h245/plan.md

## Context

- Live bridge `main-016fa51d` (sha256:d30c43ae…), live AI `modes-b0506a1d` (sha256:c5541494…).
- `016fa51d0..origin/develop -- scripts/` carries 9 commits that are not part of H2/H4/H5: #240 `POST /api/pages/from-markdown` (a 3883-line engine) and a PAT middleware change.
- Security review found no authn/authz gap and no PAT scope widening (`c26d84ed3`: `return refuse()` behaves the same as the old form). Limits: rate limit before the body read, 512 KiB body, 64 KiB markdown, 128 KB edge cap. The page is private to its owner and goes through `validatedPageContent`.
- DoS: committed bench, 251 documents at 64 KiB, worst 22 ms against a 50 ms budget (results.jsonl at 1bb05f95e). Re-bench with 12 extra shapes: worst 13.5 ms.
- Release tree (016fa51d0 + H2/H5 cherry-picks): `7f47e76e1` conflicts in `deploy/bridge-fly/Dockerfile`. The full bridge suite gives 5311 tests, 10 fail. The failures are not attributed.
- Migration `models/osionos-ai-context-per-bot-migration.sql`: `lock_timeout` 5s, and a non-concurrent unique index on `(owner_id, kind, coalesce(agent_id,''), slug)`. It replaces `(owner_id, kind, slug)` (`models/osionos-ai-context-migration.sql:55`).
- Unknown when this was written:
  - CI for 3f3edaf0a (in progress; the 3 runs before it failed);
  - whether the storage router answers the H2 list call;
  - whether the two test env files are the same account.

## Decision

The bridge is built from the CI-green develop sha, with #240 included. #240 is recorded and smoke-tested as its own promotion line (M240-18/19).

The schema migration is applied once, in a single transaction. After users have written H4 rows, rollback is image-only; the schema stays.

Conditions PC1–PC19 are in `/mnt/storage/dlesieur/scratch/promote-h245/ruling.md`.

## Alternatives considered

- **(b) release branch off 016fa51d0**: lost. The tree was never run by CI, needs a hand-resolved Dockerfile conflict, and fails 10 tests. Kept as a fallback only if CI goes red inside the #240 files (PC4).
- **(c) BLOCK**: lost. The review found no blocking defect in the 9 commits.
- **Reverse migration after writes**: refused. Rows that differ only by agent_id collide on the restored old index, and the old CHECKs refuse the new kinds.

## Consequences

- The operator owns these steps:
  - rollback tags `:rollback-h245` and new rollback scripts (PC6);
  - the bridge-main.yml window check (PC7);
  - backups and a dry run that includes the reverse script (PC8/9);
  - pre-checks (PC10) and the swap order (PC17).
- From the first per-bot row on, the schema is one-way. The old AI image still runs on it (generic 23505 handling, b0506a1d repo.ts).
- Follow-up: DEPLOY-NOTES entries for this promotion and for web main-01798ca2 (PC19).
