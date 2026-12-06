# ADR 0079 (draft): bridge promotion attempt 2 at bb89f50f8 and media signing secret

Status: proposed (draft beside the ruling; the task said "change nothing in git")
Date: 2026-12-06

## Context
- Attempt 1 (ADR 0078) was rolled back on PC12: a 64 KiB from-markdown create took 223 ms live against a 50 ms budget (logs/smoke-fm-servertime.out).
- bb89f50f8 reduces the serial BaaS depth of a child create to 2, or 3 when the workspace has share rules. It is pinned by tests/bridge/bridge-page-save-roundtrips.test.mjs.
- The bridge takes env from .env.local (docker-compose.yml:83). secrets/account.env is only for interpolation (deploy/dc.sh:18) and needs an overlay mapping.

## Alternatives
- Keep the 50 ms end-to-end bound. Rejected: it sits below the old bridge's own 106 ms control, so no build can pass.
- A relative-only bound (≤ control + margin). Rejected as the sole gate: it hides a regression that is shared by both paths.
- Put the secret in .env.local. Rejected: grobase-link rewrites that file, as the reboot on 2026-11-23 showed.

## Decision and consequences
PROCEED-WITH-CONDITIONS RC1–RC17 (ruling-2.md).
- PC12′ = p95 ≤ 75 ms single and ≤ 120 ms for 5 parallel, measured from the bridge netns.
- MEDIA_URL_SECRET is set through a bridge-main.yml mapping from account.env, with ENFORCE unmapped.
- OSIONOS_PAGE_STRICT_VERSION=0 is pinned on every recreate.
- Open finding: POST /api/pages has no rate limit, and bb89f50f8 now runs the speculative access reads before the 403.
