# 0080. The h245 bridge latency gate measures #240 against a same-run control and create against the old bridge, under absolute ceilings

- Status: proposed
- Date: 2026-12-06
- Deciders: devil (ruling-3.md). Lives with it: whoever promotes the bridge.

## Context
- Attempt 2 (ADR 0079) was rolled back on RC5 alone. From-markdown 64 KiB measured p95 116 ms against the 75 ms bound. The plain-create control in the same run measured p95 120 ms. The 5-parallel worst was 118 ms for from-markdown and 278 ms for the control (scratch/promote-h245/logs/b-rc5.out). All refusal checks passed.
- The old bridge's plain create took 106 ms single, with a 5-parallel worst of 158 ms (logs/smoke-control-oldbridge.out).
- The 75 ms bound came from a bench that assumed about 10 ms per hop (tests/bridge/bridge-page-save-roundtrips.test.mjs:2 at bb89f50f8). At serial depth 2, the live hop is about 35 ms at p50 and at most about 14 ms at the minimum.
- The control shares authorizePageCreate and insertPageRow with from-markdown (scripts/bridge-api.mjs:4489, :4503 at bb89f50f8). A ratio to the control therefore cannot see a regression in that shared path.
- The smoke ran the control and from-markdown in blocks, not interleaved (h245b-smoke.mjs:92–99).
- Unknown: the run-to-run variance of p95 on this path. There is one run per bridge, n = 20.

## Decision
RC5 is replaced by RC5′:
- An old-bridge baseline is taken before the swap.
- On the new bridge, 40 interleaved ABBA pairs of from-markdown and the control are measured.
- fm p50 ≤ control p50 × 1.15 and fm p95 ≤ control p95 × 1.25.
- New control ≤ the old baseline × 1.25, at both p50 and p95.
- Absolute ceilings: fm p95 ≤ 150 ms, and the 5-parallel worst ≤ 300 ms.
- There is one run and no re-runs. A fail means rollback.

## Alternatives considered
- **Keep 75 ms absolute.** Rejected because no create passes it, including the old bridge's 106 ms control.
- **(a) as proposed.** Rejected as written:
  - Relative-only hides a shared-path regression, as ADR 0079 already said.
  - "≤ control×1.15 or 300 ms" passes almost anything.
  - The n = 5 parallel control ranged 158–278 ms between runs, so a ratio to it is noise.
- **(b) Block until a single-round-trip RPC exists.** Rejected. The gain is estimated at −30 to −50 ms, and even then p95 ≤ 75 ms is not sure. It would also fork the canNestUnder authorization into SQL, which is a security cost. Meanwhile #240 is measured as adding nothing over a plain create.

## Consequences
- PROCEED-WITH-CONDITIONS. RC1–RC4 and RC6–RC17 carry over from ruling-2.md, including step M (RC13–RC16) and the OSIONOS_PAGE_STRICT_VERSION=0 pin (RC11). MEDIA_URL_ENFORCE stays NO-GO.
- Follow-up F-1RT, to be filed as an issue: an osionos_bridge_create_page RPC, following the precedent of rpc/osionos_bridge_upsert_workspace at :2056, or a direct DB pool. It requires a JS/SQL authorization parity test first. The 10 ms comment in the roundtrips test gets corrected.
- A fourth failure needs a new ruling, not a re-run.
