# 0091. ASAP Local is a single-owner localhost assembly of the same bridge, with no grobase

- Status: superseded for ASAP Local by ADR 0092 (2026-12-09). The Postgres path (supervisor, first run, prefix proxy, bootstrap, backup, the native build and its smoke) is deleted by the F14 ruling D5; its git history keeps it. Server profiles (L14/L15) and the router attach (L17–L20) live on in the files edition. Was: accepted with conditions (phases 0–2 may build; attach, single-owner mint and shipping are gated)
- Date: 2026-12-09
- Deciders: devil ruling 2026-12-08 (PROCEED-WITH-CONDITIONS, L1–L22); human go for every ship

## Context

- grobase is a multi-tenant platform. On the b2b VM its 34 containers use about 4.7 GiB (`docker stats --no-stream`, 2026-12-08). The goal is the same app on one computer, with no Docker and under 800 MiB in total.
- The browser calls only the bridge (`apps/osionos/app/src/shared/api/client.ts:40`). The bridge reaches the data only through `/rest/v1` and `/auth/v1`; it needs no Postgres driver and no Redis.
- `apps/osionos-electron/native/supervisor.mjs` already starts embedded Postgres, GoTrue, PostgREST, `restProxy.mjs` (which replaces Kong), the auth-gateway and the bridge as loopback child processes.

## Measured (phase 0 spike, this host, 2026-12-09)

| Fact | Result | Reproduce |
|---|---|---|
| Backend memory, idle (full schema) | PSS 251 MiB (RSS 535) | spike runner `/mnt/storage/dlesieur/scratch/asap-local/asap-local-spike.mjs` (not committed), PSS from `/proc/<pid>/smaps_rollup` |
| Backend memory, after 600 requests | PSS 318 MiB (RSS 678); 600 requests took 189 ms | same |
| The router built with `nano` plus `engines-full`, no grobase source change | 11.7 MB binary, 1 m 32 s, 0 warnings | `cargo build --profile nano -p data-plane-server --no-default-features --features nano,engines-full` |
| The router reaches the embedded Postgres and a SQLite file through `NANO_MOUNTS`, keys checked in-process | list, create, insert and list all returned 200 | spike runner |
| A fresh stock Postgres 16.4 with pgvector 0.8.0 takes every grobase migration (82) and 102 of 105 groot models | the 3 that fail are the old integer-id users model (`user.sql`, `gdpr-`, `rls-hardening-migration.sql`) | `build-native.sh` then the spike |
| Register and login through bridge, gateway and GoTrue | 200 and 200 | spike runner |

The PSS budget is measured with Postgres untuned and without the Electron window.

## Decision

ASAP Local is a second assembly of existing parts that lives in `apps/osionos-electron`. It is not a port.

- **Same features.** The bridge runs unmodified, against real Postgres, PostgREST and GoTrue. We rejected porting to SQLite or to `binocle-one`: 40+ tables, RLS and RPCs are Postgres-specific, so porting would mean a rewrite and a second schema to maintain.
- **grobase stays as it is.** The router uses existing additive cargo features (`nano`, `engines-full`). Its `default` build and every hosted default stay unchanged, and CI asserts both (L17). There is no runtime branch keyed on "local" (L18). The one grobase change is additive: a `NANO_MOUNTS` entry may carry `isolation`, parsed like a registry mount's (grobase `092e55cf`). Locally every mount is `tenant_owned`, so the owner's existing tables are served as they are; an entry without the field is owner-scoped as before.
- **Schema.** The local install applies the schema hosted runs: every grobase migration in `pg-migrate`'s glob order, then the groot models in `scripts/apply-models.sh order`, recorded in the same ledger (`osionos_model_migrations`). It skips `seeds.sql`, the old integer-id users trio, and the psql-only newsletter file, so the gateway's newsletter routes have no functions locally. The empty grobase control tables come along unused. Postgres bundles pgvector 0.8.0.
- **Dropped for one owner.** The WAF, Kong, tenant-control, adapter-registry, permission-engine, query-router, vaults, Redis and observability are not part of the local assembly.
- **ADR 0087 still holds locally.** The bridge never dials private addresses, because it shares loopback with Postgres, GoTrue and PostgREST. Only the router child dials databases the owner attached. ADR 0088/0089's "attach blocked" applies to hosted editions only.
- **Server profiles.** Local, Production, Beta and Custom URL each get their own Electron partition. Only the Local partition holds `app://`, the `__baas` relay and local powers (L14–L16).

## Conditions (from the ruling; full text in the devil memory `asap-local-ruling-2026-12-08.md`)

- **L1–L9 (build):**
  - The bridge allows exactly the `app://osionos` origin and checks Host. Today it accepts any `localhost` origin with credentials (`bridge-api.mjs:2815-2824`), which needs a separate ruling because it is a hosted concern too.
  - Every listener requires a per-install secret, and health checks prove identity. EADDRINUSE is fatal. Child processes are monitored and log to 0600 files.
  - The app holds a single-instance lock. GoTrue signup is off once the owner exists.
  - Each child gets an allowlisted environment. Data directories are 0700.
  - NATIVE is hardened before it ships.
- **L10–L13 (data):**
  - Backups are a logical `pg_dump`, with a CI round trip.
  - pgdata records its Postgres major version and refuses to start on a mismatch.
  - A backup runs automatically before migrations.
  - The data survives a test of 20 SIGKILLs under write load.
- **L14–L16 (profiles):** partition isolation, hardened remote profiles, and no PTY in Local without its own ruling.
- **L17–L20 (attach a database):** additive features only, and only the router dials. The router runs with inbound auth enforced and refuses the suite's own ports and loopback HTTP. Credentials are stored with `safeStorage`; a 0600 file is the warned fallback.
- **L21 (single-owner mint):** a per-launch secret is passed over IPC only, never over HTTP.
- **L22 (ship):** a measured RAM artifact under 800 MiB, Electron included.

## Consequences

- The bridge binds `0.0.0.0` (`bridge-api.mjs:5767`) and the router defaults to `0.0.0.0` (`config.rs:327`). The local supervisor pins both to 127.0.0.1 (the bridge through `OSIONOS_BRIDGE_HOST`, osionos `ce15492ca`).
- The local bundle needs pgvector built for each target platform. It is built for linux-amd64 only.
- The bridge's mount routes call the TS query-router (`/query/v1/<dbId>/…`) and a tenant-mounts URL. Locally `native/dataFacade.mjs`, served by the rest proxy under `/query/v1`, maps them onto the router's `/data/v1` API and lists the attached mounts by id, name and engine. Transactions, read-only SQL and the probe route answer 404; automations answer an empty list.
- A fresh hosted database built by `apply-models.sh` would also have ended on `wiki-surface`'s constraint without `'code'`. The shared order now puts `code-surface` last but one (`scripts/tests/apply-models-order.bats`).
- No fresh-install path reproduces `user.sql`, `gdpr-migration.sql` or `rls-hardening-migration.sql` against grobase's uuid `users`, on hosted either. Live has them through ledger adoption. Retiring or rewriting them is separate work.
- Not in scope: multi-user local servers, and sync between a local workspace and an online one.

## Status of the conditions (2026-12-09)

| Condition | Status | Evidence |
| --- | --- | --- |
| L1–L9 | Met, except the hosted origin-reflection ruling (separate) | `test/smoke/native-smoke.sh app` 6/6; spike 16/16 |
| L10–L13 | Met | backup restore: 253 tables identical; 20/20 SIGKILL restarts, 0 lost |
| L14–L16 | Met | `native-smoke.sh profile` 5/5 |
| L17–L20 | Met | `native-smoke.sh mounts` 11/11: a SQLite file and a second Postgres attached, existing rows read and written through the bridge, detach answers 403, no DSN in the bridge's environment, every listener on 127.0.0.1 |
| L21 | Not needed: GoTrue and the gateway stay, so there is no single-owner mint | — |
| L22 | Met | 656.9 MiB PSS signed in, Electron and the router included (`native-smoke.sh app`) |
