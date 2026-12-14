# Quoting inexact numbers inside JSON documents is out of scope

- Decided: 2026-12-14 by devil in
  [ADR 0104](../docs/adr/0104-a-numeric-field-a-double-cannot-hold-reads-as-its-digit-string.md).
- Holds while the decoder receives untyped row JSON (`query.rs:196`, `row.rs:62`).

Paths below start in grobase `src/data-plane-router/crates/data-plane-pool/src/postgres/`
at `e74d7c8f`. The review is ruling NX1–NX10 (devil, 2026-12-14).

## The concept

Returning long decimals as strings protects record fields from rounding (`row_tests.rs:73`).
Extending that rule to every number in a JSON or JSONB document changes its type
(ruling NX1–NX10, context).

## Why not

Writing the changed document back can break numeric casts, `jsonb_typeof` checks and
`@>` containment. A stored string becomes indistinguishable from a quoted number
(same ruling). Nested object numbers and raw JSON cells can still round
(`row_json.rs:103`, `cell.rs:70`).

- A JSONB scalar number or flat numeric array can still be quoted (`row_json.rs:11`).
- Keeping 17 digits of a long document integer can yield a nearby double (`row_json.rs:177`).

Looking up column types with `describe_schema` would add an uncached catalog query
(`schema.rs:111`; ruling NX1–NX10).

## Prior requests

The 2026-12-14 proposal quoted numbers at every depth in both records and raw JSONB cells
(ruling NX1–NX10).

## Reopen when

Reconsider lossless JSON numbers if a schema cache or typed SELECT supplies column types
at decode time, or if the workspace enables serde_json `arbitrary_precision` for another reason.
