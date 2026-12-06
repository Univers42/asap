# 0084. Step M retry and bridge attempt 7 (curated, Redis held back)

- Status: Accepted
- Date: 2026-12-06
- Deciders: devil (ruling-7), builder and operator for the h245 promotion

## Context
- Step M rolled back by its own smoke: the smoke read `j.mediaSign`, the body is `{capabilities}` (bridge-capabilities.mjs:42).
- An invalid `sig` answers 403 even with enforce off (bridge-media.mjs:62-77); stripping it answers 200.
- H2/H5 already live in cbefebe15 (bridge-media.mjs:50-54, :211-224). Remaining develop delta: H3 backgrounds, 355d1a88f, 957b72a7b.
- Live Redis host mini-baas-redis, version unverified.

## Decision
Retry Step M on cbefebe15 with the existing secret (RG1–RG7). Attempt 7 = develop minus 957b72a7b under the RF harness (RG8–RG13). 957b72a7b ships alone after RG14–RG17.

## Alternatives
- Whole develop incl. 957b72a7b: couples a rate-limit store change (outage on Redis down at 'refuse' sites) to a latency gate; a failure can't be attributed.
- Regenerate the secret on retry: two secrets in history, no gain.
- Keep invalid-sig 403 with enforce off: zero security, breaks links after rollback/rotation.

## Attempt 7 outcome (2026-12-06)
- H2/H5 shipped in cbefebe15 (main-cbefebe1, live since attempt 6, 14:41:28Z), not in attempt 7.
- Attempt 7 = release/h245g 6fb81643f (develop b71097bb8 + revert of 957b72a7b) → main-6fb81643 d0793e8f1be6, live 16:52:30Z.
  Image delta vs cbefebe15: H3 backgrounds, 355d1a88f, and b71097bb8 (RG6: invalid sig falls through while enforce is off).
- Gate (prereg-7.txt, one run, H_N=80): RC5'c p50 ratio 1.000 PASS; F-2ND 1.059 (INFO, <= 1.30). RG10/RG11 PASS.
- RG12, beta anonymous 16:59Z: /api/media, DELETE /api/media/<key>, launcher-settings, sign, workspace settings GET/PATCH,
  page config PATCH all 401 (none 404; already 401 before the swap, logs/g-rg12-pre.out).
- Still open: Step M (Part A, own window), 957b72a7b (RG14–RG17).

## Consequences
PROCEED-WITH-CONDITIONS on Step M and curated attempt 7; BLOCK on 957b72a7b until RG14–RG17. RG6 (invalid sig falls through when enforce off) must land before ENFORCE. Full list: ruling-7.md.
