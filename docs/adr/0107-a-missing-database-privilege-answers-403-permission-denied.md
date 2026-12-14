# 0107. A missing database privilege answers 403 permission_denied

- Status: Accepted. grobase `789ddd3e` (develop); the desktop client wording ships in the
  same release (PD9).
- Date: 2026-12-14
- Deciders: ruling PD1–PD12 (devil, 2026-12-14).

## Context

A database login that lacked a privilege for a table or row got HTTP 502 `backend_error`
from the data-plane router. The desktop app counted that 502 as offline and retried writes
that can never succeed while the grant is missing. A missing privilege was indistinguishable
from a gateway fault.

## Decision

> A statement the engine refuses for a missing privilege answers 403 with error code
> `permission_denied`; the engine's own message text never reaches the client.

1. **The answer.** `DataPlaneError::PermissionDenied { engine, code }` maps to HTTP 403,
   error code `permission_denied`, message "the database login lacks a privilege for this
   table or row (<engine> <code>)". The engine's text names logins, schemas and objects; it
   is only logged.
2. **Matched by numeric code only.**

   | Engine | Codes | Note |
   | --- | --- | --- |
   | PostgreSQL | 42501 | also row-level security, hence "or row" |
   | MySQL / MariaDB | 1142, 1143, 1044, 1370 | |
   | SQL Server | 229, 230, 262, 300 | |

3. **Not mapped, on purpose.**

   | Code | Reason |
   | --- | --- |
   | MySQL 1227 | the router may issue privileged session statements |
   | SQL Server 297, 4060, 916 | connect-time / missing database |
   | 18456, 1045, 28P01 | login failures; stay 502 |
   | SQLite READONLY | file/mount condition; already 400 |
   | SQLITE_AUTH | the router's own authorizer |
   | MongoDB 13 | not mapped yet |

4. **403 does not collide.** `capability_gated`, `tenant_suspended` and `scope_denied` keep
   their codes; clients must branch on the code, not the status.
5. **One mapper.** The circuit breaker never counts a `permission_denied`. The PocketBase
   surface has its own 403 arm. The Nano (desktop) build uses the same mapper.

## Measured

Live, 2026-12-14, SQL Server test container:

- INSERT without grant → 403 (229).
- SELECT of a column denied with `DENY SELECT (w)` → 403 (230).
- The old router answered 502 for both.
- The body contained no table, schema or login name.

## Alternatives considered

- **Keeping 502 for every engine refusal.** The desktop counted it as offline and retried
  writes that can never succeed; a missing grant is a fact about the login, not a gateway
  fault.
- **Matching the engine's message text.** The text names logins, schemas and objects; the
  numeric code carries the refusal without the names.
- **Mapping every permission-shaped code.** MySQL 1227 can come from the router's own
  session statements; SQL Server 297, 4060 and 916 are connect-time or missing-database
  faults; login failures are not table privileges.
- **A distinct HTTP status.** 403 already carries `capability_gated`, `tenant_suspended`
  and `scope_denied`; the error code, not the status, tells the answers apart.

## Consequences

- The router reads every column of a table, so one denied column makes the whole table
  unreadable: still 403, not a partial read.
- The client wording ships in the same desktop release (PD9).
- PD10 — does the web bridge relay the 403 unchanged — is unverified.

## What this does NOT do

- MongoDB error 13 is not mapped yet.
- Login failures 18456, 1045 and 28P01 stay 502; a wrong password is not a missing table
  privilege.
- SQLite READONLY stays 400 (file/mount); SQLITE_AUTH is the router's own authorizer, not
  the engine's privilege answer.
- MySQL 1227 and SQL Server 297, 4060, 916 stay unmapped.
- No partial read of a table with one denied column.
- No measurement of the web bridge relaying the 403 (PD10).

## Rollback and commits

Revert grobase `789ddd3e` (router), then the desktop client wording: notion-database-sys `dd369462` and osionos `63516ecc`.
