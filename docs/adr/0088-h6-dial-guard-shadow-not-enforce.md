# 0088. The live data plane runs the dial guard in shadow, not enforce; H6 waits for a separate enforce plane

- Status: accepted
- Date: 2026-12-06
- Deciders: devil (ruling); grobase operator and osionos H6 builder live with it

## Context

- The live image is `sha-e71ab899…-dynamodb` (f7ba15b13189), which equals /opt/grobase HEAD e71ab899. Read-only via `ssh b2b`.
- Guard modes are off|shadow|enforce, default off. A typo refuses startup (`data-plane-pool/src/dial_guard/mod.rs:46`, `data-plane-server/src/environment.rs:66,98`).
- Only static `DATA_PLANE_MOUNTS` count as Platform. Every registry mount is Tenant (`data-plane-pool/src/resolver.rs:67,287`). The check is skipped only for Off or Platform (`dial_guard/scope.rs:143`). No allowlist exists.
- Enforce refuses RFC1918, loopback, link-local/metadata, CGNAT and ULA (`dial_guard/classify.rs`).
- Live `public.tenant_databases` holds 29 mounts, all last healthy on 2026-12-06. The 26 `osionos_workspace_databases` rows join to them. Their hosts are docker service names on 172.18.0.0/16 (seed DSNs; the live DSNs are encrypted, so this is inferred).
- `/v1/probe` is mounted only when `DATA_PLANE_PROBE == "1"` (`routes/probe.rs`, `routes/mod.rs:149-152`). The timeout is 3 s. The rate key `probe:{mount.id}` is chosen by the caller.
- Live `DATA_PLANE_INBOUND_AUTH=shadow`, so unsigned calls are served (`routes/inbound_auth.rs:165-168`). There was 1 unsigned `/v1/query` call since 2026-11-29.
- Kong routes only `/data/v1` to the data plane (`kong.yml:820-831`). The authenticated, tenant-scoped probe is query-router `GET /:dbId/probe` (`query-router/src/query/probe.controller.ts`, `probe.service.ts`).
- The flags reach the container only through the hand override `/home/dlesieur/grobase-overrides/data-plane-inbound-shadow.yml`. Nothing in the Makefile or .env references it, so a `make up` reverts every override.
- Unknown when this was written: the per-row hosts of the encrypted DSNs (RK10 measures them), and the identity of the unsigned caller.

## Decision

- The live data plane runs `DATA_PLANE_DIAL_GUARD=shadow` and `DATA_PLANE_PROBE=1`, set in the existing override file and applied by recreating that one service under conditions RK1–RK11 (/mnt/storage/dlesieur/scratch/h6/ruling-grobase-guard.md).
- Enforce on the shared plane is BLOCKED, because it refuses every internal mount, which is a live outage.
- H6 (external DB attach) stays BLOCKED until L1–L4 hold:
  - L1: a ≥72 h shadow inventory;
  - L2: H6 mounts dial from a separate enforce-only data plane on an egress-only network, routed by a registry mark that tenants cannot set;
  - L3: inbound auth is enforce on that plane;
  - L4: there is no static-mount workaround.

## Alternatives considered

- **Enforce on the shared plane now**: refuses all 29 internal mounts, including the 26 osionos DB views.
- **Subnet allowlist (172.18/16)**: BLOCKED 2026-10-30 (C13). Any tenant DSN could then reach every platform DB.
- **Exact host:port allowlist**: platform DBs stay dialable from H6 DSNs, which gives a credential-guess oracle on `postgres:5432`.
- **Move internal mounts to `DATA_PLANE_MOUNTS`**: static mounts match any tenant (G4 P8), so this is a cross-tenant leak.
- **Operator-set provenance mark on the shared plane**: viable, but it needs inbound auth enforce first and widens the trust placed in query-router. It is the fallback if L2's second plane costs too much.

## Consequences

- Shadow changes no dials. It yields the `would_deny` inventory that the enforce re-rule needs. The cost is a ~5–15 s data-plane restart.
- The flags are fragile until RK11 persists the override dir; a `make up` silently returns to off.
- HC44 is amended to "the plane that dials H6 mounts runs enforce".
- HC45–HC51 bind the bridge: only the 7 guarded engines (mongo, sqlite and http refused); read-only server-side; tenant from the session; a least-privilege Kong credential; a sealed DSN with redaction tests; probe through query-router with a revision bump; a per-user and per-tenant rate limit plus audit.
- HC52 requires re-submitting with the RK10 evidence and the L2 design before any H6 code.
