# 0082. Attempt 5 ships the 502 replay and idempotent page create on the attempt-4 base, not the develop tip

- Status: proposed
- Date: 2026-12-06
- Deciders: devil (ruling-5), builder and operator for the h245 promotion

## Context

- Attempt 4 (86b999e79) passed every gate except RD10. There was one 503, "Workspace access could not be verified", on control pair 2 at 12:17:38.709Z, taking 12 ms (logs/d-rc5.out, rd10 count=1). It was rolled back to main-016fa51d at 12:21:31–45Z.
- The membership RPC POST never reached the WAF or Kong. 0 "retried" lines appear in d-rc5-bridge.log, d-rc5a-bridge.log or d-watch-rollback.log.
  - The cause given is a tailscale-serve HTTP/2 502 after a WAF GOAWAY: 4 occurrences in the VM tailscaled log on 2026-12-06.
  - That cause is reported, not re-read by the judge.
- bad4b1e1b replays an idempotent call once on a 502, a second 502 being returned as is, and logs the membership 503 cause without tokens (`scripts/bridge-baas-transport.mjs`, replayOnce).
- 182ebc5a9 makes the bridge mint page ids (`row.id = clientId ?? randomUUID()`). A 23505 resolves to the stored row only when owner, workspace and parent match; otherwise it answers 409 `id_conflict`.
- Option B is 86b999e79 with those two commits cherry-picked (scratch: 55569ef54, dfe2f1a5a).
  - The picks were clean, with 7 files changed (+277/−47).
  - The bridge suite gives 5371/5388 against a baseline of 5362/5379, and the 9 failures are identical environment failures.
  - The targeted tests pass 43/43.
- The develop tip adds the H3 backgrounds, the H5 launcher prefs, 355d1a88f (export runner gate) and 957b72a7b (a shared Redis fixed-window rate limit using PEXPIRE NX, which needs Redis 7.0 or newer).
  - The live redis_version is unknown. grobase-redis is built FROM alpine:3.21.

## Decision

Attempt 5 ships Option B under RE1–RE11 (ruling-5.md):
- CI on the exact sha;
- RD2 reset to 4 idempotent sites;
- a read-only check of the live osionos_pages unique indexes and triggers;
- RD10 split into client 5xx (fail), retried 502s (INFO, more than 5 fails) and membership-cause lines (classified);
- read-only tailscaled 502 counts;
- every RC5' and RD gate carried over, with one run only.

The develop tip ships later under its own ruling.

## Alternatives considered

- **A: the develop tip.**
  - It changes the from-markdown limiter semantics. The smoke has a margin of 1 in a 60 s window of 20, so the gate would measure two variables.
  - On a Redis older than 7, keys grow with no TTL and the sandbox and runner 503 permanently.
  - It adds a Redis round trip, bounded at 1 s, to every limited route.
  - The authz for PATCH backgrounds, export and prefs is unreviewed.
  - Cost: an unattributable failure, or a stuck 503 in production.
- **Change the WAF HTTP/2 keepalive or the tailscale-serve mode now.**
  - This removes the cause instead of absorbing it, but it is a second live-infrastructure variable with no ruling of its own.
  - Cost: two variables, and an infrastructure change whose rollback path is not drafted.
- **Re-run attempt 4 unchanged.**
  - Without a replay, the same intermittent 502 gives a client 503 again.
  - Cost: a coin-flip gate.

## Consequences

- Verdict: PROCEED-WITH-CONDITIONS (RE1–RE11).
- Step M follows the gate, and ENFORCE stays NO-GO.
- The promoted sha is not on develop. The next promotion of the develop tip must contain the same two commits, by patch-id.
- A 502 from Kong or PostgREST is replayed for idempotent calls too. F-502SRC narrows this.
- Follow-ups: F-H2GOAWAY, F-EMPTYID and F-502SRC; F-N26, F-POOL, F-503 and F-1RT carry over.
