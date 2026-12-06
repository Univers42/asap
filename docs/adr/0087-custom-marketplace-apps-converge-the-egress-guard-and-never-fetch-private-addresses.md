# 0087. Custom marketplace apps ship Link → Embed → check → Integrate on one converged egress guard; the bridge never fetches private addresses

- Status: accepted
- Date: 2026-12-06
- Deciders: devil (risk magistrate); builder and osionos maintainers live with it

## Context

All facts are at osionos app origin/develop b71097bb8. The full ruling is in /mnt/storage/dlesieur/scratch/apps-db/ruling.md.

- There are three SSRF guards today:
  - `scripts/bridge-url-guard.mjs`, used by the webhook and the link preview;
  - `scripts/bridge-unfurl-addr.mjs` and its companions;
  - `services/osionos-ai/src/connections/blockedAddress.ts`.
- url-guard allows `::7f00:1`, `::127.0.0.1`, `::a9fe:a9fe`, `2002:a9fe:a9fe::`, Teredo and 192.88.99.1. The unfurl guard and osionos-ai refuse them. Probe: a scratchpad script over copies of the guards, 2026-12-06.
- The holes are latent today: ENETUNREACH on this host, which has no IPv6 default route.
- Publishing has no review. handleMarketplacePublish sets visibility='public' immediately after text moderation (`scripts/bridge-api.mjs` ~3480–3540).
- launchUrl can be PATCHed after publishing without validation (`bridge-api.mjs` ~3409, ~3440–3478).
- The OAuth broker keeps tokens in an in-memory Map (`scripts/bridge-oauth.mjs`).
- The CSP frame-src `https:` is report-only and admits every https host (`docker/services/node/nginx.conf`, #342).
- `takeToken` falls back to a per-process limiter when the store is down, unless `whenStoreDown:'refuse'` is passed (`scripts/bridge-ratelimit.mjs:95-100`).
- Unknown when this was written: the grobase guard ruling that H6 attach depends on does not exist.

## Decision

- Native "New database" entries ship (PROCEED).
- Custom apps ship as PROCEED-WITH-CONDITIONS RL1–RL27, in this unit order:
  1. Link;
  2. guard convergence;
  3. Embed;
  4. the check probe;
  5. Integrate, header/bearer only, re-ruled before live.
- External DB attach stays BLOCKED until HC44–HC52 hold and the grobase guard ruling exists.
- The bridge never fetches private, LAN, CGNAT or Tailscale addresses.
- Custom-app credentials are per user and envelope-sealed.
- Every AI call to a custom API needs approval, including GET.

## Alternatives considered

- **Extract a new guard from url-guard.** Rejected: it would copy the weakest of the three. The probe shows 8 addresses it lets through.
- **An admin-allowlisted LAN fetch.** Rejected: the bridge host runs Kong, docker 172.x and Tailscale. See .out-of-scope/bridge-fetch-of-private-addresses.md.
- **A per-host CSP frame-src list.** Rejected: it is unbounded, and enforced `https:` already admits every host. The sandbox plus the cross-site check is the control.
- **A workspace-shared credential.** Rejected: it is a confused deputy (F3). See .out-of-scope/shared-custom-app-credential.md.

## Consequences

- The webhook and link preview inherit the stronger classifier in U2.
- Publishing a custom app needs a real review queue, or custom apps stay unpublishable.
- OAuth Integrate waits for a persistent, sealed token broker.
- Reopen when the grobase guard ruling lands (B2), or when a review queue exists (RL22).
