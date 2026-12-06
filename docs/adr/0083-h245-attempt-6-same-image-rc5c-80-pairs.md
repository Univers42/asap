# 0083. Attempt 6 re-runs the same image with RC5'c pre-registered at 80 pairs

- Status: Accepted
- Date: 2026-12-06
- Deciders: devil (ruling-6), builder and operator for the h245 promotion

## Context

- Attempt 5 (main-cbefebe1, cbefebe15) passed every gate except RC5'c. The fm p50 was 48 against a control p50 of 40,
  a ratio of 1.200 against a 1.15 bound (logs/e-rc5.out). It was rolled back to main-016fa51d.
- 182ebc5a9 adds no network call on a successful create. `insertPageOnce` sends one POST and calls `fetchPageRow`
  only on a 23505. `idempotent` is stripped in `replayOnce` before the wire. Both arms changed identically.
- The latency is bimodal, and the slow mode (~70 ms) follows the slot position: the second request was slow 13/20
  for both arms in attempt 5.
- Paired, attempt 5 shows no fm excess: HL 0.5 ms [-10.0, 14.5], sign test 19/18, geo-mean 1.023.
  A within-pair label swap fails the gate with P=0.244.
- Attempt 4 (HL 7.2 ms, geo-mean 1.174) passed with a ratio of 1.081.
- Monte Carlo of the p50 gate: P(fail) at n=40 is 0.07/0.53/0.86 at +0/+6/+10 ms; at n=80 it is 0.03/0.56/0.92.

## Decision

Attempt 6 ships the same image under RF1-RF12 (ruling-6.md). RC5'c keeps its statistic and its 1.15 bound at H_N=80,
pre-registered before the run. The baseline is re-taken at H_N=80. The paired geo-mean, HL and position counts are
printed as INFO only. It is one run with no re-run, and a second RC5'c fail stops the series until F-2ND is diagnosed.

## Alternatives considered

- **Switch to the paired geo-mean gate (point <=1.10, upper 95% <=1.25).**
  - It has more power, but its false fail is 0.21 at n=40, and it would be chosen after seeing attempt 5.
  - Cost: a moved goalpost and a gate that fails 1 in 5 identical runs at n=40.
- **Re-run at n=40.**
  - Cost: a gate that fails about 1 in 4 on these data, decided by noise.
- **Change the code.**
  - There is no per-create cost to remove.
  - Cost: a new unreviewed variable in the gate.
- **Space the pair requests.**
  - This removes the position effect, but it changes the cadence against the RC5'a baseline.
  - Deferred to F-2ND.

## Consequences

- Verdict: PROCEED-WITH-CONDITIONS (RF1-RF12).
- The run takes about 2x as long and creates about 320 throwaway pages; cleanup is verified (RF9).
- RD8 sees twice as many samples, so it is stricter.
- New follow-up F-2ND. F-H2GOAWAY, F-EMPTYID, F-502SRC, F-N26, F-POOL, F-503 and F-1RT carry over.
