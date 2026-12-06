# 0090. The data plane trusts body identity only from a verified caller class, and admin/raw is unmounted by default

- Status: proposed
- Date: 2026-12-06
- Deciders: devil (ruling); grobase owner lives with it

## Context

- Shadow inbound auth serves unsigned /v1 calls; body roles drive `require_admin` (grobase e71ab899 routes/admin.rs, helpers.rs:311-333, inbound_auth.rs).
- Functions Workers get `net: "inherit"` by default (functions-runtime/src/net-policy.ts:22-23); `env` is off (worker-env.ts). /functions/v1 allows an anonymous JWT and has no ACL (kong.yml:1070-1095).
- Agency tenant DSN is the postgres superuser (agency-tenant.sh:52,117; live rolsuper=t).
- query-router sends inline_dsn on every call (rust-data-plane.proxy.ts:511); bridge relies on ADMIN_BYPASS=1 (agency-tenant.sh:96).
- Unknown: unsigned /v1/probe and /v1/query callers (11 would_deny, peer not logged); data-plane history before 2026-12-06T20:12:57Z.

## Decision

admin/raw is mounted only with DATA_PLANE_ADMIN_RAW=1 and then requires TenantControl class in every mode. Body admin roles/scopes are honoured only from QueryRouter/TenantControl classes. Functions run on their own network with the net allowlist on by default; /functions/v1 deploy needs an admin ACL; GoTrue signup is off on the VM. Enforce order: per-caller keys → policy shadow 72 h → inbound enforce → policy enforce.

## Alternatives considered

- **inline_dsn only on TC migrate**: breaks every osionos DB view (proxy.ts:511).
- **ADMIN_BYPASS=0 tonight**: bridge edits to seeded rows silently revert (agency-tenant.sh:96).
- **Inbound enforce alone**: 13 containers hold the shared token, so Legacy signatures still pass.

## Consequences

- PROCEED-WITH-CONDITIONS RN1–RN14 (scratch h6/ruling-admin-raw.md); BLOCK on the two alternatives above.
- Least-privilege tenant role and bypass→0 are follow-ups (RN12, RN13); post-incident abuse check RN14 closes the incident.
