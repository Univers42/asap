# 0081. The bridge caps and warms its BaaS pool, and replays only reads, before the burst gate is re-run

- Status: proposed
- Date: 2026-12-06
- Deciders: devil (ruling-4), builder and operator for the h245 promotion

## Context

- Attempt 3 (bb89f50f8) passed every condition except RC5'e. Five parallel from-markdown calls took 85, 104, 1059, 1068 and 91 ms (logs/c-rc5.out). Sequential p50 was 34 ms and p95 76 ms, against the old bridge's 82 and 132 ms (logs/c-rc5a-baseline.out).
- The link relay listens with socat's default backlog (`docker-compose.grobase-link.yml:25`). Its netns shows ListenOverflows 59 and ListenDrops 59 (`/proc/<socat pid>/net/netstat`, read 2026-12-06, cumulative since 2026-11-29T19:36:41Z). Each sample near 1 s is one SYN retransmit.
- 86b999e79 does three things. It caps the undici pool at 10 and warms it at start and on each ping. It replays a request once after a socket-level error, for GET, HEAD, and `idempotent: true` only. It marks the two `osionos_bridge_list_workspaces` calls as idempotent (`scripts/bridge-api.mjs@86b999e79:1295`, `:1998`).
- The RPC is a STABLE SQL SELECT in the repo (`models/osionos-bridge-migration.sql:218-250`).
- The transport tests pass 17/17 on node:22 v22.23.5, the image runtime (`docker/services/bridge/Dockerfile:13`), in 3 of 3 runs. On v26.13.0, 2 of the 17 fail: the bundled-Agent canary, and replay after "other side closed".
- The dry-run 503 came from the old bridge 016fa51d (logs/c-dry-baseline.out).
- Unknown when this was written:
  - the live definition of the RPC (RD3);
  - the error class of the 503 (RD10);
  - the relay's overflow rate under normal traffic.

## Decision

The bridge, not the relay, absorbs bursts. It holds at most 10 warm sockets to BaaS and queues beyond that. It replays once, on a socket failure, and only for reads and calls explicitly marked idempotent.

Attempt 4 ships 86b999e79 under RC5'a-h unchanged, including the absolute 300 ms worst-of-5 ceiling, plus RD1-RD14 (ruling-4.md):
- a 10-parallel probe with a 400 ms ceiling;
- no sample at or above 900 ms;
- the relay overflow delta, printed;
- a retry and 503 log capture across the smoke and the 10-minute watch.

## Alternatives considered

- **Raise the socat backlog in the same step.** This loses on attribution: two variables in one gated run. It also loses on cost: recreating the relay drops the Kong, Redis and mail aliases for every frontend for about 10 s, and a live-only edit is reverted by the heal job, which re-runs make link from the checkout. It is deferred to its own ruling, triggered by RD9.
- **Relax RC5'e to a relative or wider ceiling.** This loses because 300 ms is the line that caught the regression. The old-bridge worsts were 232 and 278 ms, and the modelled new worst is 76 ms.
- **Retry every request on a socket error.** This loses because a reset after the body was sent cannot be told apart from one that was processed, so an insert could be written twice.
- **A 50-burst against live.** This loses because it loads the shared live database and runs into the from-markdown rate window. A stub bench covers it instead (F-POOL).

## Consequences

- PROCEED-WITH-CONDITIONS, RD1-RD14. One run. A FAIL means rollback to 016fa51d, and attempt 5 needs a new ruling.
- New failure class: 10 sockets held by slow bodies starve every other BaaS call, up to the 8 s deadline. This is tracked as F-POOL.
- The fix depends on the Node 22 runtime. A major Node bump silently falls back to an uncapped pool with no replay (measured on v26.13.0). This is tracked as F-N26, with RD4 as the guard until then.
- The 503 stays unexplained until it is classified. F-503 logs the cause code on the membership 503.
- The socat backlog remains open. It is reopened if RD9 shows a bridge-caused overflow delta, or if the counter grows over 24 h of normal traffic.
