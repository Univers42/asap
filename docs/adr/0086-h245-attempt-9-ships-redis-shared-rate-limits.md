# 0086. Bridge attempt 9 ships 957b72a7b (Redis-shared rate limits) after the shared key is proven under its real name

- Status: Accepted
- Date: 2026-12-06
- Deciders: devil (ruling-8a RI1–RI7 on ruling-8 RH1–RH10), builder and operator for the h245 promotion

## Context

- Result: LIVE since 2026-12-06 19:12:19Z (main-b71097bb c962b923eb5e); every gate PASS.
- Attempt 8 (ADR 0085) cleared every gate except RH3. RH3 read `rl:take:pages-from-markdown%3A<user>`. The kv facade prefixes every key with `osb:` (bridge-kv.mjs:30, :53-55, :202-205), so the written key is `osb:rl:take:pages-from-markdown%3A<user>`. Attempt 9 uses the same image (main-b71097bb sha256:c962b923eb5e, develop b71097bb8) and changes only the probe's key name.
- **The bridge's Redis is link-redis 7.4.12 on this host.** The bridge reaches it through the track-binocle-grobase-link-1 alias `mini-baas-redis`. It is not the VM's mini-baas-redis (7.2.11). INFO `redis_version` was read through the bridge's own OSIONOS_BRIDGE_REDIS_URL (logs/j-rh2.out). Ruling 8's "Redis 7.2" refers only to the local drill (redis-drill/run3).
- Prod runs one bridge replica, so the fail-open ceiling is N× with N = 1. The refuse sites are bridge-runner.mjs:161 (`run:<user>`, 503 "Runner rate limit unavailable") and bridge-ide-sandbox.mjs:104 (`ide-create`, kv 503). The beta-lane bridge (N = 2) is where the ceiling is re-ruled, including which Redis each bridge resolves: two bridges on two different Redis servers would silently become per-host limits.
- **RH9, reworded:** while Redis is down, session refresh fails on the server (bridge-sessions.mjs:525 fails closed; issue https://github.com/Univers42/osionos/issues/346 stands). The client keeps the session: kv_unavailable is not in FINAL_CODES (sessionRefresh.ts:40), and non-final failures return 'kept' (:244-246). A Redis outage is therefore a window where refresh fails. It is not a sign-out.

## What happened (evidence: scratch/promote-h245/logs/j-*, redis-drill/run4/)
- RI1: rh3-probe-9.mjs differs from rh3-probe-i.mjs only in the key line (39) and the label (46). sha256 091ad247…
- RI2 local proof, run4 (redis 7.4.11 alpine, all steps run in the attempt-9 image):
  - burst: 20 ok + 1 429, backend redis;
  - probe: PASS get=20 pttl=59762;
  - the three controls all returned missing: (a) the unprefixed key, (b) a fresh uuid, (c) a probe 62003 ms after the burst.
- RI3 (RH2) at 19:01:56Z on the live main-6fb81643: `osb:rl:take:probe:<uuid>` returned EXEC=[1,1,pttl>0], INFO redis_version 7.4.12 → PASS.
- prereg-9.txt was written at 19:03:27Z. RF8 passed twice.
  - Baseline on main-6fb81643, 19:04:40–08:57Z: B50 36, B95 81, 5par 149, W10b 305, RF9 0.
  - RH7 re-read: rollback-bridge-h245i.sh sha256 a4c2642c…, unchanged.
- Swap 19:12:06–19Z (logs/j-swap.out):
  - healthy; pin 1, keepalive 1;
  - env names a412eacd… unchanged; MEDIA_URL_SECRET 1, ENFORCE unset;
  - Redis connected=1, switched_to_memory=0; anon 401 ×4;
  - overlay diff = comment + image line.
- RH4 gate, one run 19:12:23–18:57Z (logs/j-rc5.out). Every check PASS:
  - RC5′c fm p50 35 vs ctl 35, ratio **1.000** (bound 40.3); p95 ratio 1.000;
  - RC5′d 0.972/1.000;
  - 5par 124; RD7 269; RD8 max 269;
  - client 5xx 0; RE6 0/0/0; RE7 0/0; RD9 59→59; RF9 0.
  - RF4 INFO: geo-mean 1.007 [0.883, 1.150].
  - F-2ND INFO: 0.507.
- **RH3 PASS (RI4):**
  - t_first → t_probe = 58 ms;
  - `osb:rl:take:pages-from-markdown%3A<user>` get=20, pttl=59865 (≤ bound 60942), get_ms 1.65;
  - 0 "switched to memory" since start.
  - The shared stage is live on prod. RI5 was not needed.
- RH5/RH6 watch from 19:12:06Z: 30/30 min clean to 19:42:26Z (logs/j-watch.log): five_xx 0, runner_503 0, kv_unavailable 0, switched_to_memory 0, redis_refuses 0, healthy, restarts 0; 429 SKIP (the bridge logs no 4xx).

## Decision
957b72a7b is live. The per-route limits are now shared through link-redis (one store, N = 1 bridge). Nothing else changed in the window (RH10): the overlay diff is the comment plus the image line, and ENFORCE is off.

## Consequences
- Each from-markdown request now pays one pipelined Redis round trip (~1.7 ms GET from inside the bridge). It did not show in fm p50 (35 vs 35).
- At N = 1, a Redis outage leaves the limits per process, exactly as before 957b72a7b. Runner and ide-create answer 503 for the length of the outage.
- Until #346 lands, a planned Redis restart is a refresh-failure window. Announce it.
- Rollback stays available: logs/rollback-bridge-h245i.sh, image-only to main-6fb81643. The rl:take:* keys expire within their window (≤ 3600 s).
