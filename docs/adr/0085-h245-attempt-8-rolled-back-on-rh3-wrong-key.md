# 0085. Bridge attempt 8 (957b72a7b, Redis-shared rate limits) is rolled back on RH3: the proof read the wrong key

- Status: Accepted
- Date: 2026-12-06
- Deciders: devil (ruling-8), builder and operator for the h245 promotion

## Context

- Result: attempt 8 ran and was rolled back; 957b72a7b is not live.
- Live main-6fb81643 = develop b71097bb8 minus 957b72a7b. The delta between them equals `git show 957b72a7b` exactly (0-line sorted diff; logs/i-build.out). The image delta vs main-6fb81643 is 34 scripts files, all inside 957b72a7b's set.
- The Redis this bridge talks to is not the VM's mini-baas-redis (7.2.11). In the bridge, the host `mini-baas-redis` resolves to track-binocle-grobase-link-1 (alias on mini-baas_mini-baas), which answers INFO `redis_version:7.4.12`, the version of track-binocle-grobase-link-redis-1 on this host (logs/i-rh2.out addendum). Both are >= 7.0.
- The local drill (redis-drill.md, run3/) found:
  - 'local' sites fail open to the per-process bucket;
  - 'refuse' sites answer 503;
  - a hung Redis stalls a request for at most 1 s;
  - Redis recovers in ~1.2 s without a restart.
- Prod runs 1 bridge replica (logs/e-rollback.out:3-7), so the fail-open ceiling is N× with N = 1, the limit every route enforces live today. It becomes 2× when the beta-lane bridge (BL4) shares the store; that is the point where the ceiling is re-ruled.
- incrWindow uses MULTI/EXEC/PTTL (bridge-redis.mjs:257-268), and the connect probe does not test them (:146-151). RH2 tested them in the live container: EXEC = [1, 1, pttl > 0].
- Fail-closed (refuse) sites, by design an outage while Redis is down:
  - bridge-runner.mjs:161 `run:<user>`: 503 "Runner rate limit unavailable; retry shortly." (:162-164)
  - bridge-ide-sandbox.mjs:104 `ide-create:<user>` and `ide-create:*`: the kv 503 ("The shared key/value store is unavailable.") on box start
- Pre-existing and unchanged: session refresh (bridge-sessions.mjs:525) answers 503 when Redis is down. Issue: https://github.com/Univers42/osionos/issues/346. On that 503 the client keeps the session (sessionRefresh.ts:40, :244); a sign-out follows only if Redis stays down past the access token's expiry.

## What happened (2026-12-06, evidence in scratch/promote-h245/logs/i-*)
- RH1: build main-b71097bb sha256:c962b923eb5e from b71097bb8, no revert; CI run 47682611573 green on the first attempt.
- RH2: PASS before the swap.
- Swap at 18:46:48–47:02Z, healthy. Media signing stayed mapped (MEDIA_URL_SECRET 1, ENFORCE unset), Redis connected=1 and switched_to_memory=0.
- RH4 gate, one run (18:47:08–53:42Z): every gate PASS.
  - RC5′c fm p50 33 vs ctl 34, ratio 0.971 (bound 39.1); the fm p50 did not rise from the extra pipelined round trip.
  - The 21st request got a 429 (try1, retry_after=3, which is the local bucket).
  - Client 5xx 0, RF9 0.
- **RH3 FAIL:** the GET of `rl:take:pages-from-markdown%3A<user>` returned no key (pttl -2).
  - The kv facade prefixes every key with `osb:` (bridge-kv.mjs:30, :52-54, :202-205), so incrWindow writes `osb:rl:take:...`. RH3, as worded in ruling-8 and implemented in rh3-probe-i.mjs, read the unprefixed name.
  - A SCAN at 18:54:50Z (logs/i-diag-scan.out) found 0 keys under either name. The 60 s windows from the gate had already expired, so this cannot tell a key-name error from a shared stage that did not write.
  - The liveness of the shared stage on prod is therefore UNKNOWN. Under the pre-registered rule (missing key = FAIL), it was rolled back.
- Rollback at 18:54:08–22Z through logs/rollback-bridge-h245i.sh: d0793e8f1be6 healthy, overlay cmp == backup, MEDIA_URL_SECRET 1, ENFORCE unset.
- In the candidate window 18:46:48–54:08Z: five_xx 0, runner_503 0, kv_unavailable 0, switched_to_memory 0. The RH6 watch ran 6 of its 30 minutes before it was stopped for the rollback.

## Decision
957b72a7b stays out of prod. Attempt 9 needs a new ruling. That ruling names the key as `osb:rl:take:<encodeURIComponent(key)>`, and attempt 9 changes nothing else.

## Alternatives
- Keep it reverted. This costs nothing at N=1, but it leaves the beta-lane bridge (BL4) with doubled limits once it lands.
- Fix session refresh first. That couples two units, and the 503 is live on both sides of the swap (#346).
- Re-drill on beta. Beta's /api is the prod bridge, so a beta drill would be a prod outage.

## Consequences
- RH3 fails closed by design: a missing key rolls back. The rule worked, and the cost was one 7-minute window with no client-visible error.
- Until #346 lands, a planned Redis restart is a possible sign-out event: announce it or avoid it.
- Re-rule the fail-open ceiling when a second bridge shares the store.
