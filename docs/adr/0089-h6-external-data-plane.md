# 0089. External databases dial from a second, read-only, egress-fenced data plane

- Status: accepted (built dark; live per unit after the 2026-12-09 re-rule)
- Date: 2026-12-06
- Deciders: devil ruling on design-plane2; human go required for every live step

## Context

- Plane 1 dial guard is in shadow, and enforce is blocked (ADR 0088). The shadow window ends 2026-12-09 20:12Z.
- The revision trigger already bumps on any credential-column change (`grobase scripts/migrations/postgresql/094_tenant_databases_revision.sql`). The next migration is 096.
- The control-plane seal is scrypt plus AES-256-GCM with no AAD (`control-plane/internal/crypto/crypto.go:81`). HC50 requires only "sealed or credential_ref".
- DOCKER-USER already jumps to OSIO-IDE on the VM. FORWARD and INPUT policies are DROP, and iptables uses the nft backend.
- The guest's slirp gateway 10.0.2.2 maps to host loopback. The host has public listeners on 80, 8443, 16443, 10250, 25000 and 27018.
- `/v1/admin/raw` trusts a body-supplied identity (`data-plane-server/src/routes/admin.rs:57`).
- Unknown: the unsigned /v1/query caller (Kong: 10 GET /data/v1/query in 24 h, 9 returned 405). The router's WAN port-forwards are also unknown.

## Decision

External databases (`plane='external'`, immutable, set at register) are served only by a second process of the same image with ROLE=external. That process:

- mounts only the read routes and kinds
- sits on dp2 networks behind a dedicated nft chain plus an INPUT drop
- uses the control-plane DSN seal

Routing fails closed. The bridge reaches it through the Kong consumer `osionos-bridge-h6`. All of this is behind `H6_EXTERNAL_PLANE=off` until promoted.

## Alternatives considered

- **Plane-1 enforce**: blocked by ADR 0088, because internal mounts resolve as Tenant.
- **Bridge-side envelope store plus credential_ref**: plane 2 would need internal Redis to resolve it, which breaks P1. It also creates a second secret store (see `.out-of-scope/bridge-side-dsn-envelope-store.md`).
- **DOCKER-USER rules alone**: they miss INPUT-path destinations (the gateway, 10.0.2.15, sshd 4242).

## Consequences

- Verdict: PROCEED-WITH-CONDITIONS, RM1–RM23 (`/mnt/storage/dlesieur/scratch/h6/ruling-plane2.md`). D5 extensible: BLOCK.
- G1, G2, B and U may be built and merged dark now. Live waits for the post-2026-12-09 re-rule and a human go, done in executor steps.
- The no-AAD row-swap residual is a tracked follow-up. The WAN hairpin (RM6) must be resolved before G1 goes live.
