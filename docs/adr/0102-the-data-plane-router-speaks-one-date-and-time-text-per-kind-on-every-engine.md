# 0102. The data-plane router speaks one date and time text per kind on every engine

- Status: Accepted. Commits `91faa8c8`..`73a4bca7` on grobase develop (pushed 2026-12-13); not released.
- Date: 2026-12-13
- Deciders: devil (ruling 2026-12-13, temporal-wire); the desktop builder lives with it.

## Context

The table UI gets a date/time panel for columns declared as date, time or timestamp. The wire
was measured on five live engines before any change. Anyone editing a date cell of an attached
MySQL, MariaDB or SQL Server database in ASAP Local hits what follows.

MySQL and MariaDB read a DATE with a midnight time and a `Z`, and refuse that same text on
write (temporal probe 2026-12-13, mysql; mariadb):
```
READ mysql c_date date contract={"family":"date"} row1="2024-02-29T00:00:00.000000Z"
WRITE mariadb c_date sent="2025-03-09T00:00:00.000Z" status=409 readback=null verdict=REFUSED
```

MySQL stores `+02:00` text into a DATETIME shifted without saying so; MariaDB refuses it
(temporal probe 2026-12-13, mysql; mariadb):
```
WRITE mysql c_datetime sent="2025-03-09T16:45:10+02:00" status=200
  readback="2025-03-09T14:45:10.000000Z" verdict=CHANGED
WRITE mariadb c_datetime sent="2025-03-09T16:45:10+02:00" status=409 readback=null verdict=REFUSED
```

SQL Server reads every date/time column, NULL included, as `<unsupported-column-type>`; writes
return 200 but cannot be read back (temporal probe 2026-12-13, mssql):
```
READ mssql c_date date contract={"family":"date"} row1="<unsupported-column-type>"
  row2="<unsupported-column-type>" row3="<unsupported-column-type>"
WRITE mssql c_date sent="2025-03-09" status=200 readback="<unsupported-column-type>" verdict=SAME
```

CockroachDB spells a timestamptz with `Z` where PostgreSQL spells `+00:00` (temporal probe
2026-12-13, cockroachdb; postgresql):
```
READ cockroachdb c_timestamptz timestamptz contract={"family":"datetime_tz",
  "modifiers":["with_time_zone"]} row1="2024-02-29T11:45:10.123456Z"
READ postgresql c_timestamptz timestamptz contract={"family":"datetime_tz",
  "modifiers":["with_time_zone"]} row1="2024-02-29T11:45:10.123456+00:00"
```

## Decision

One text per kind, produced and parsed in one place:
`grobase: src/data-plane-router/crates/data-plane-core/src/temporal.rs` (`91faa8c8`):

- `date_text`: `YYYY-MM-DD`. `civil_text`: `YYYY-MM-DDTHH:MM:SS`, no zone.
- `time_text`: `HH:MM:SS`, fraction only when non-zero, trailing zeros trimmed.
- `duration_time_text`: signed `HH:MM:SS[.f]`; MySQL TIME is a duration over 24 h and below zero.
- `instant_text`: UTC civil text + `+00:00`. `fits_precision`: no fraction digit past precision (0..=9).
- `parse_write_text`: strict; the whole text must be one accepted spelling (`YYYY-MM-DD`,
  `HH:MM:SS`, `YYYY-MM-DDTHH:MM:SS`, the last with `Z`/`+HH:MM`; also `HH:MM`, space separator).
- `temporal_fit::write_fit` (`2b3687e1`): the one place the zone-fit rule lives — zoned text into
  a zone-less column, or unzoned/date-only text into an instant column, is refused.
  grobase: src/data-plane-router/crates/data-plane-core/src/temporal_fit.rs:25

Adapters format by column type, never invent a zone. Rulings 2026-12-13; `pool/` =
`src/data-plane-router/crates/data-plane-pool/src/`, grobase `eeb14ba5`:

- An instant is civil text plus an explicit offset; three spellings are accepted on write and
  all canonical on read (TW8): `+00:00` (MySQL, MariaDB, SQL Server, PostgreSQL on a UTC
  server), the server's offset such as `+05:30` (PostgreSQL elsewhere), `Z` (CockroachDB).
  PostgreSQL/CockroachDB pin no session zone and rewrite no read; at +05:30 every instant
  round-trips (TW5, TW12), a misfit write refused 409 (TW7, `pool/postgres/convert.rs:164`).
- MySQL/MariaDB keep the UTC pin `SET time_zone = '+00:00'` on connect; a `NOW()` default in an
  ASAP session lands in a DATETIME as UTC (Caveat, `pool/mysql/dial.rs:191`). Zero/partial dates
  read null (TW4), invalid non-zero dates as server text (`temporal.rs:85`). Zoned TIMESTAMP
  writes convert to UTC and store (TW6); unzoned/date-only text into TIMESTAMP refused 409 (TW7).
  Overlong fractions sent as given (TW9): MySQL 8.0 rounds half up/carries, MariaDB 11.4
  truncates (Caveat, `temporal_write.rs:3`); TIME over 24 h/negative keeps engine text (TW11).
- SQL Server reads first (`a63af331`): the six date/time types read as their value, `datetime`
  rounded to the millisecond, an undecodable cell as the placeholder; datetimeoffset reads as
  `+00:00`, stored offset dropped (Caveat, `pool/mssql/temporal.rs:46`). Writes guarded, not
  refused wholesale (`eeb14ba5`): one `INFORMATION_SCHEMA.COLUMNS` read in the default schema,
  409 for zoned text into date/time/smalldatetime/datetime/datetime2 and unzoned text into
  datetimeoffset (TW10); errors 241/242/295/8115 answer 409 (`344cfb16`, `error.rs:19`).
- SQLite is out: advisory affinity (`pool/sqlite/contract.rs:73`); older date editor, no rewrite.
  Frontend (pushed, not released): notion-database-sys `58b5dbb4`, osionos `cdeeddb9b` — a
  declared date/time/datetime/instant column gets the date panel, written back in declared shape.

## Measured

Router `eeb14ba5`, live engines. `utc4` at UTC baseline; `0530b` at +05:30 (four zone-capable engines).

```
utc4  DONE mariadb shape_other=0 echo_bad=0 value_bad=4 zone_bad=0 fraction=6 civil_bad=0 engine_error=0 restore_failed=0
utc4  DONE mssql shape_other=0 echo_bad=0 value_bad=3 zone_bad=0 fraction=5 civil_bad=0 engine_error=0 restore_failed=0
utc4  DONE mysql shape_other=0 echo_bad=0 value_bad=4 zone_bad=0 fraction=6 civil_bad=0 engine_error=0 restore_failed=0
utc4  DONE cockroachdb shape_other=0 echo_bad=0 value_bad=1 zone_bad=0 fraction=8 civil_bad=0 engine_error=0 restore_failed=0
utc4  DONE postgresql shape_other=0 echo_bad=0 value_bad=1 zone_bad=0 fraction=8 civil_bad=0 engine_error=0 restore_failed=0
0530b DONE mariadb shape_other=0 echo_bad=0 value_bad=4 zone_bad=0 fraction=6 civil_bad=0 engine_error=0 restore_failed=0
0530b DONE mssql shape_other=0 echo_bad=0 value_bad=3 zone_bad=0 fraction=5 civil_bad=0 engine_error=0 restore_failed=0
0530b DONE mysql shape_other=0 echo_bad=0 value_bad=4 zone_bad=0 fraction=6 civil_bad=0 engine_error=0 restore_failed=0
0530b DONE cockroachdb shape_other=0 echo_bad=0 value_bad=1 zone_bad=0 fraction=8 civil_bad=0 engine_error=0 restore_failed=0
0530b DONE postgresql shape_other=0 echo_bad=0 value_bad=1 zone_bad=0 fraction=8 civil_bad=0 engine_error=0 restore_failed=0
```

Echo byte-identical, instant kept at both zones, civil/zone mismatches refused on all five.
`value_bad` is expected rounding/range refusal, e.g. `VALUE mssql c_smalldatetime
sent="2024-02-29T23:59:59" … readback="2024-03-01T00:00:00"` and `VALUE mysql c_timestamp
sent="1970-01-01T00:00:00+00:00" status=409` (outside MySQL's TIMESTAMP range).

```
CARRY mariadb c_time sent="23:59:59.6" status=200 readback="23:59:59" verdict=TRUNCATED
CARRY mariadb c_datetime sent="2024-12-31T23:59:59.6" status=200 readback="2024-12-31T23:59:59" verdict=TRUNCATED
CARRY mariadb c_timestamp sent="2024-12-31T23:59:59.6+00:00" status=200 readback="2024-12-31T23:59:59+00:00" verdict=TRUNCATED
CARRY mysql c_time sent="23:59:59.6" status=200 readback="24:00:00" verdict=ROUNDED-CARRY
CARRY mysql c_datetime sent="2024-12-31T23:59:59.6" status=200 readback="2025-01-01T00:00:00" verdict=ROUNDED-CARRY
CARRY mysql c_timestamp sent="2024-12-31T23:59:59.6+00:00" status=200 readback="2025-01-01T00:00:00+00:00" verdict=ROUNDED-CARRY
CARRY mssql c_smalldatetime sent="2024-12-31T23:59:59.6" status=200 readback="2025-01-01T00:00:00" verdict=ROUNDED-CARRY
ZONE mssql c_datetime2 sent="2025-03-09T16:45:10+05:30" status=409 readback=null verdict=REFUSED
ZONE mssql c_datetimeoffset sent="2025-03-09T16:45:10+05:30" status=200 readback="2025-03-09T11:15:10+00:00" verdict=SAME spelling=OFFSET
CIVIL mssql c_datetimeoffset sent="2025-03-09T16:45:10" status=409 readback=null verdict=REFUSED
ZONE postgresql c_timestamptz sent="2025-03-09T16:45:10+05:30" status=200 readback="2025-03-09T16:45:10+05:30" verdict=SAME spelling=IDENTICAL
```

MariaDB truncates, MySQL/MSSQL round and carry; MSSQL refuses zone/civil mismatches; PG keeps +05:30.

## Alternatives considered

- **A — accepted.** Change the wire for everyone: one function per engine; no pinned consumer found.
- **B — refused.** Frontend translation: engine knowledge in every client, hosted callers stay broken.
- **C — refused.** An opt-in keeps the broken default; revisited only if TW1 finds a real caller.

## Consequences

The devil ruling 2026-12-13 (temporal-wire) acceptance conditions; `met` evidence is above.

| id | requires | status |
|---|---|---|
| TW1 | grep grobase + hosted call logs for temporal consumers before non-desktop deploy | open |
| TW2 | per-engine unit tests pin the new strings; MySQL read column-aware | met |
| TW3 | round-trip matrix per engine, fsp 0/6, UTC and +05:30; echo byte-identical | met |
| TW4 | MySQL zero dates read null, null write accepted; sql_mode measured first | met |
| TW5 | pin MySQL/PG sessions to UTC or measure the offset; measure NOW() default | met |
| TW6 | zoned TIMESTAMP writes converted to pinned UTC, instant preserved | met |
| TW7 | zoned-to-civil refused 409; civil-to-datetime_tz refused unless engine refuses | met |
| TW8 | datetime_tz one spelling, or all spellings declared canonical | met |
| TW9 | refuse writes past column fsp, or record rounding and carry in test + Caveat | met |
| TW10 | MSSQL reads first, writes after measurement | met |
| TW11 | TIME over 24 h and negative keeps engine text; extremes in TW3 | met |
| TW12 | PostgreSQL output byte-identical on a UTC server | met |
| TW13 | router first, one engine per commit; grobase_ref bump after frontend checks | checks met; bump open |
| TW14 | rollback reverts engine commits newest first; mixed-engine bumps refused | amended |
| TW15 | this ADR in groot docs/adr with the ruling's facts and TW1–TW15 | this record |

TW1: grobase tree checked at `14206a90` (only the adapter's own unit test read the old MySQL
shape); hosted call logs not checked, blocking any hosted deploy. TW13: checked on screen
2026-12-13 in the packaged Linux app (router `eeb14ba5`, osionos `cdeeddb9b`): a panel edit of
row 1, read back in the server itself and restored, on MySQL (date, datetime, datetime(6),
timestamp(6), time(6)), MariaDB (date, datetime(6), timestamp), PostgreSQL (date, timestamp(3),
timestamptz) and SQL Server (date, smalldatetime, datetime2, datetimeoffset); fractions kept.
The `grobase_ref` bump rides the next desktop release. Tests (grobase `eeb14ba5`, `core/` =
`src/data-plane-router/crates/data-plane-core/src/`): TW2 `pool/mysql/temporal_tests.rs:14`,
`pool/mssql/temporal_tests.rs:18`, `pool/mssql/temporal_write_tests.rs:34`,
`pool/postgres/cell/temporal_tests.rs:30`, `pool/postgres/cockroach_contract_tests.rs:78` (`:119`
TIMESTAMPTZ); TW9 `pool/mysql/temporal_write_tests.rs:171`; TW11 `pool/mysql/temporal_tests.rs:154`,
`core/temporal_tests.rs:82`.

## What this does NOT do

Code caveats a caller acts on (each a `Caveat:` comment at the cited line):
- TW9 fractions: grobase: src/data-plane-router/crates/data-plane-pool/src/mysql/temporal_write.rs:3
- Lookup cost: grobase: src/data-plane-router/crates/data-plane-pool/src/mysql/temporal_write.rs:73
- NOW() in UTC: grobase: src/data-plane-router/crates/data-plane-pool/src/mysql/dial.rs:191
- Raw text pass: grobase: src/data-plane-router/crates/data-plane-pool/src/mysql/temporal.rs:142
- Offset dropped: grobase: src/data-plane-router/crates/data-plane-pool/src/mssql/temporal.rs:46
- MSSQL rounding: grobase: src/data-plane-router/crates/data-plane-pool/src/mssql/temporal_write.rs:3
- Unguarded write: grobase: src/data-plane-router/crates/data-plane-pool/src/mssql/temporal_write.rs:51
- Affinity only: grobase: src/data-plane-router/crates/data-plane-pool/src/sqlite/schema.rs:36

SQL Server writes are guarded, not refused wholesale: a table outside the default schema or
behind a synonym is written unguarded; a datetimeoffset reads back as `+00:00`, offset dropped.
SQLite is out (affinity, no rewrite). `interval` stays read-only until its round trip is built —
the probe's write of `1 day 02:03:04.123456` is refused (temporal probe 2026-12-13, postgresql).
Nothing is released or deployed: ASAP Local 0.6.26 ships the older router (grobase `14206a90`);
a MySQL `YEAR` cell is still read-only in the app (frontend, follow-up);
hosted untouched, TiDB unmeasured. Rows written wrongly before the fix cannot be undone by rollback.

## Rollback and commits

Rollback (TW14) reverts newest first; `2b3687e1` (shared rule) sits between the engine commits,
so reverting `905e560f` alone no longer applies cleanly — revert the engine commit and the
desktop `grobase_ref` pin together; mixed-engine bumps refused. grobase develop, oldest first:

- `91faa8c8` one temporal text primitive the engine adapters share
- `905e560f` MySQL and MariaDB read and write date and time text by column type
- `9e8dc931` PostgreSQL takes a time-with-zone write and pins its date and time bytes
- `a63af331` SQL Server date and time columns read as their value, not as unsupported
- `2b3687e1` the rule for a date or time text that does not fit its column lives once, in the core
- `344cfb16` SQL Server answers 409 with its own words when it refuses a value
- `eeb14ba5` SQL Server refuses a date or time write that would lose or invent a time zone
- `73a4bca7` MySQL rounds and MariaDB truncates extra fraction digits, and the write path says so
