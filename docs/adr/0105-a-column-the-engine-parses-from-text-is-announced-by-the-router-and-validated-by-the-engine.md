# 0105. A column the engine parses from text is announced by the router and validated by the engine

- Status: Accepted. grobase `e03f02d1`, `315a2007`, `82b3c554` and osionos `849d410e8`
  (library `f5397757`) are on their develop branches since 2026-12-14; not released; not
  promoted to the live stack.
- Date: 2026-12-14
- Deciders: ruling PT1–PT13 (devil, 2026-12-14) and ruling TI1–TI12 (devil, 2026-12-14).

## Context

Grobase paths below start in `src/data-plane-router/crates/`; osionos library paths start
in `src/shared/notion-database-sys/`.

Columns whose types have no JSON form (`inet`, `interval`, `money`, ranges, and peers) were
read-only in the table. On PostgreSQL, a JSON string sent to those twelve types was refused
before reaching the server (`e03f02d1`). On MySQL, MariaDB and SQL Server, an engine-rejected
value answered 502 (a gateway fault) instead of saying the value was refused (`315a2007`).

## Decision

> A column whose contract carries `text_input: true` accepts a JSON string that the router
> binds as the engine's text input; the engine validates it.

1. **Wire format and binding.** One predicate (`text_wire_eligible`) selects `Format::Text`
   for a JSON string on the twelve PostgreSQL OIDs (`TEXT_WIRE_TYPES`), and both
   `encode_format` and `to_sql` call it (`data-plane-pool/src/postgres/text_wire.rs:5-26`,
   `convert.rs:109-110,157`). SQLSTATE `54000` maps to 409 (`value_fault.rs:2`).
2. **Optional boolean contract.** `ColumnContract.text_input` is serialized only when true
   (`data-plane-core/src/type_contract.rs:53`). "The field is absent unless true. A client
   treats absence as: do not offer a text editor for this type." An older router never sends
   it; an older client ignores it (`liveSchemaMapper.ts:150-152`, `liveTypes.ts:81-82`).
3. **No client grammar check.** "The client does not validate the grammar. A refused value
   answers 409 (or 400) with the engine's reason; the client keeps the old value and shows
   the reason and the typed text." MySQL/MariaDB SQLSTATE classes 22/23 and SQL Server value
   conversion, truncation, overflow and spatial/hierarchyid 6522 errors map to 409
   (`mysql/error.rs:32`, `mssql/error.rs:26-54`).
4. **Read-back.** "After a single-cell save the client shows the value the engine returned for
   the columns it wrote" (`liveCellWrites.ts:127-138`): an `inet` typed `10.0.0.1` may read
   back differently, and `money` is rounded by the server.
5. **Never announced:** arrays, enums, extension and user-defined types, `json`/`jsonb`,
   `macaddr8`, `tstzrange`, `daterange`, inferred columns, and domains (the catalog reports
   the base type but the bind parameter has the domain's own OID; `schema.rs:201`,
   `contract.rs:41-45,118`).

## Measured

All measurements dated 2026-12-14:

- **PostgreSQL 16 and CockroachDB v24.3.20 writes:** PostgreSQL 16 passed 48 checks, 0 fail,
  no 502. CockroachDB v24.3.20 passed 12, 0 fail, no 502 (four types: `inet`, `interval`,
  `bit`, `varbit`).
- **Schema announcement (`82b3c554`):** PostgreSQL announces the twelve types (`interval`,
  `inet`, `cidr`, `macaddr`, `money`, `xml`, `bit`, `varbit`, `int4range`, `tsrange`,
  `point`, `tsvector`) and none of: a domain over `inet`, `inet[]`, an enum, `json`, `jsonb`,
  `macaddr8`, `tstzrange`, `daterange`, `text`, `int`. CockroachDB announces `inet`,
  `interval`, `bit`, `varbit` and not `tsvector`, `inet[]`, `jsonb` (`cockroach_contract.rs:39-40`).
- **Value-fault 502 counts before → after `315a2007`:** MySQL 21 → 0, MariaDB 21 → 0, SQL
  Server 22 → 0.
- **Frontend gate on the text-cells change:** 8034 tests pass, 0 fail.
- **On screen (Linux build of osionos `849d410e8`, router `82b3c554`, PostgreSQL 16):** an
  `inet` cell saved `192.168.1.77/24` and the engine held it; `not-an-ip` was refused with
  the engine's reason and the typed text, old value kept; `money` typed `12.345` read back
  `$12.35`; a `jsonb` cell saved and showed the engine's key order; a domain-over-`inet`
  cell did not open an editor. Not checked on macOS or Windows.

## Alternatives considered

- **A modifier bit on the type instead of a boolean field.** Modifiers come from static
  lexicon JSON and describe the declared type across all builds; `text_input` describes what
  this router build and dialect can bind, avoiding two sources of truth.
- **Validating the grammar in the client.** The grammar belongs to the engine and changes
  with engine, version and server settings (`money` follows `lc_monetary`); a client copy
  would refuse values the engine accepts and accept values it refuses.
- **A hand-written binary encoder per type in the router.** Twelve encoders to write and
  keep correct, each a second parser next to the server's own; text binding uses the
  server's parser and needs one predicate shared by format and payload.
- **Announcing the types client-side from a hard-coded list.** A separate client list can
  drift from what the router build and dialect bind (`TEXT_WIRE_TYPES`).

## Consequences

- `tsvector` text is stored as written lexemes, not `to_tsvector` output; `money` follows the
  server `lc_monetary`.
- Localized or differently quoted SQL Server 6522 messages still answer 502 (`mssql/error.rs:18`).

## What this does NOT do

- Only PostgreSQL and CockroachDB announce `text_input` today.
- SQL Server `hierarchyid`, `geography`, `geometry` and `sql_variant` columns are not covered;
  reading such a table still fails (separate ruling MU1–MU23, not landed).
- CockroachDB `tsvector` is not announced because its bind path was not measured.
- JSON cells are edited as JSON text by a separate client rule (`jsonCellEdit.ts:16-32`) and
  are never `text_input`; a JSON value holding an integer beyond `2^53−1` stays read-only.

## Rollback and commits

Revert `e03f02d1`, `315a2007`, `82b3c554` (grobase) and `849d410e8` / `f5397757` (osionos).
Live promotion needs approval.
