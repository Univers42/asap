# 0104. A NUMERIC field a double cannot hold reads as its digit string

- Status: Accepted. `e54f6b83..e74d7c8f` pushed to grobase develop on 2026-12-14;
  not released; not promoted to the live stack.
- Date: 2026-12-14
- Deciders: ruling NX1–NX10 (devil, 2026-12-14). Grobase router owners maintain the wire format.

## Context

Grobase paths at `e74d7c8f` start in `src/data-plane-router/crates/`. Bare Rust filenames
start in `data-plane-pool/src/postgres/`, except `decimal.rs` one directory up.
Server paths start in `data-plane-server/src/`.

PostgreSQL and CockroachDB return rows through `to_jsonb(t)` (`crud_build.rs:91,118,197`,
`query.rs:196,233`). The old parser rounded long NUMERIC fractions through f64. Saving the
row could overwrite the original digits (`e54f6b83:row.rs:90`).
Writes accept digit strings for NUMERIC and INT8 but reject them for FLOAT4 and FLOAT8
(`convert.rs:133-175`).

Quoting at every depth would change nested documents and raw JSON cells. Even `avg(int)`
can produce about 20 digits and would often become a string (ruling NX1–NX10, context).
PocketBase checks access in memory (`pb/records.rs:668`). Its old fallback could grant access
by sorting a numeric string against a number as text (`e54f6b83:pb/predicate.rs:699`).

## Decision

> A NUMERIC field or array element whose value a double cannot hold reads as its digit string.

For PostgreSQL and CockroachDB records, check whether printing the double recovers the
decimal value. Quote only under one object key followed by zero or more array indices
(`row_json.rs:103`, `decimal.rs:8`, `row_tests.rs:112`). Other numbers keep their JSON type.

> Floats in request and response JSON are parsed correctly rounded (IEEE nearest); a
> spelling with more than 17 significant digits may differ by one ULP from routers before
> e74d7c8f, and NUMERIC values an f64 cannot hold are sent as strings (NX1).

The workspace uses `float_roundtrip` to match rule parsing (`src/data-plane-router/Cargo.toml:121`,
`cell/float_tests.rs:7`). Access rules and automations compare a number and a numeric string
numerically (`pb/predicate/evaluation.rs:147`, `automations.rs:112-132`).

## Measured

Plain serde vs. new decoder with float rounding (`e74d7c8f` message lines 33–40 from subject).
Medians cover seven alternating runs of 1,000 rows with 12 fields (`row_cost_tests.rs:61`).
Use ratios on a shared machine because absolute times vary (`row_cost_tests.rs:58`).

| Fields per row | Old → new (µs) | Ratio | NX7 limit |
|---|---:|---:|---:|
| Six fractional | 726.6 → 877.7 | 1.21× | 1.25× |
| No fractional or long tokens | 707.5 → 728.8 | 1.03× | 1.05× |
| Six 20-digit values | 774.5 → 1117.4 | 1.44× | None |

Each quoted token allocates a string in the worst case (`row_json.rs:147`).
PostgreSQL 16 and CockroachDB v24.3.20 each passed 21/24 live checks. Tested floats stayed
numbers and decimals survived write-back. The probe lost BIGINT precision on the other three
checks per engine (`e74d7c8f` message lines 43–46).

## Alternatives considered

- **Quote at every depth.** This changes stored types on write-back. See the
  [document decision](../../.out-of-scope/quoting-inexact-numbers-inside-json-documents.md).
- **Decode by column type.** Each read would need an uncached catalog query or a new cache
  (`schema.rs:111`).
- **arbitrary_precision.** Affects untagged and flatten across crates (ruling NX1–NX10, alternatives).
- **Opt-in.** Reads lost digits and writes accept strings (ruling NX1–NX3).

## Consequences

- Clients must accept either a number or a string for NUMERIC (`cell.rs:67`, `row_tests.rs:73`).
- Fraction or exponent literals use double precision in rules (`pb/predicate/evaluation.rs:143`).
- Two long NUMERIC columns returned as strings sort as text (`pb/predicate/evaluation.rs:178`).
- A JSONB scalar number or flat numeric array can be quoted (`row_json.rs:11`).
- A composite field inside a nested object can still round (`row_json.rs:12`).
- CockroachDB DECIMAL `1E+400` fails the whole row (`row_json.rs:13`).
- Digits in keys or strings can trigger an extra scan (`row_json.rs:43`).
- Keeping 17 digits of a long document integer can yield a nearby double (`row_json.rs:177`).
- On PostgreSQL ≤11 with `extra_float_digits=3`, FLOAT8 may read as a string and fail
  write-back (ruling NX8, `convert.rs:156`). Live impact was not measured.

## What this does NOT do

Nested object numbers, raw JSON cells and aggregates can still round (`row_json.rs:103`,
`cell.rs:70`, `query.rs:108,122`). BIGINT above 2^53 stays a JSON number and `JSON.parse`
can round it (`row_tests.rs:73`). Desktop precision and SDK string support were not measured.
PostgreSQL lists use offsets without a keyset cursor (`query.rs:196`, `tx.rs:271`).

## Rollback and commits

Revert `e74d7c8f` to undo both changes. Live promotion needs approval (ruling NX1–NX10).
