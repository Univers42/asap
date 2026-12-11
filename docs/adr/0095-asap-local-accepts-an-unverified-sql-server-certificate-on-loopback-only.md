# 0095. ASAP Local accepts an unverified SQL Server certificate only when every SQL Server is on loopback

- Status: accepted (2026-12-11)
- Date: 2026-12-11
- Deciders: devil (PROCEED-WITH-CONDITIONS); owner of apps/osionos-electron

## Context

- The router verifies a SQL Server certificate against the system roots (`apps/grobase/src/data-plane-router/crates/data-plane-pool/src/mssql/adapter.rs:126-152`). Its one bypass is the process-wide `DATA_PLANE_TLS_INSECURE=1`, which also permits `#insecure` on a `rediss://` DSN (`redis_tls.rs:44-66`).
- A stock SQL Server signs its own certificate. Measured 2026-12-11 with SQL Server 2022 and the router of CI build 48806405175 (`apps/osionos-electron/test/connectivity/run.sh`): every query answered 502 "mssql checkout failed: Timed out in bb8"; with the switch set, 200.
- ASAP builds only `redis://` DSNs and refuses `?` and `#` in a pasted connection string (`apps/osionos-electron/desktop-mounts.js`).

## Decision

`trustsLocalSqlServerCertificate` (`desktop-mounts.js`) sets the switch for a router start only when at least one SQL Server is attached, every attached SQL Server's stored host is exactly `127.0.0.1`, `localhost` or `[::1]`, and no DSN starts with `rediss:` or contains `#`. The router restarts on every attach and detach, so the rule is applied again each time. Encryption stays required either way.

## Alternatives considered

- **A "trust this certificate" box per database**: the switch is process-wide, so ticking it for one database would silently stop checking a remote one.
- **A CA file picker** (`DATA_PLANE_TLS_CA_FILE`): the right answer for a remote server with a private CA; more UI, not built yet.
- **Leave verification on**: SQL Server, a listed engine, then works for no default local install.

## Consequences

- On loopback the check guarded only against another program on the same computer posing as the server. On a computer shared with other accounts, a program that takes the SQL Server port while the server is down receives the login; verification would not stop it, since the real certificate is self-signed too.
- An ssh forward that ends on loopback counts as loopback: ssh verified the far host, and the leg from there to the database is the owner's choice.
- A self-signed SQL Server on loopback stops answering once a SQL Server on another host is attached; the attach error says why. A remote SQL Server with a self-signed certificate cannot be attached.
- Other spellings of loopback (`127.0.0.2`, `::ffff:127.0.0.1`, `LOCALHOST`, `localhost.`) count as remote. A mount stored before this rule has no host and counts as remote until attached again.
- `logs/router.log` records, on each start, whether certificates are verified, with no DSN.
