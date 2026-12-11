# ASAP Local attach datasets

Run `./run.sh up` and `./run.sh verify` from this directory. Requires Docker Compose v2 with BuildKit, Node 20+, and host `sqlite3`. All published sockets bind to `127.0.0.1`. The eleven Docker services share a 5,664 MiB memory limit in total. TiDB and FerretDB use official server images with their seed clients added locally. FerretDB's DocumentDB backend stays inside the Compose network.

Each dataset has five tables or collections and 5,400 records. Counts in the table order below are 40, 360, 600, 1,800, and 2,600. Every `up` reloads the fixture tables and clears DB 0 on the two dedicated key-value services. `./run.sh down` removes the `asapdata` Compose services and volumes. SQLite remains at `/mnt/storage/dlesieur/asapdata/library.db`.

| Engine | Port | ASAP attach type | User / database | Domain | Tables or collections |
| --- | ---: | --- | --- | --- | --- |
| PostgreSQL 16 | 56001 | postgresql | asap / asapdata | Restaurant chain | restaurants, menu_items, customers, orders, order_items |
| MySQL 8 | 56002 | mysql | asap / asapdata | E-commerce | categories, products, shoppers, purchases, purchase_lines |
| MariaDB 11 | 56003 | mariadb | asap / asapdata | Clinic | departments, clinicians, patients, appointments, procedures |
| MongoDB 7 | 56004 | mongodb | asap / asapdata (authSource=admin) | Software issue tracker | projects, contributors, milestones, issues, comments |
| SQL Server 2022 | 56005 | mssql | sa / asapdata | HR and payroll | teams, job_grades, employees, timesheets, payroll_entries |
| Redis 7 | 56006 | redis | asap / 0 | Game sessions and leaderboard | games, seasons, players, sessions, leaderboard_entries |
| CockroachDB | 56007 | postgresql | asap / asapdata (no password, sslmode=disable) | Banking ledger | branches, clients, accounts, transfers, ledger_entries |
| Valkey 8 | 56008 | redis | asap / 0 | IoT sensor fleet | sites, gateways, sensors, readings, alerts |
| TiDB | 56009 | mysql | asap / asapdata | Logistics and shipping | depots, routes, carriers, shipments, tracking_events |
| FerretDB | 56010 | mongodb | asap / asapdata | Learning platform | subjects, courses, learners, enrollments, submissions |
| SQLite | — | sqlite | local file | Public library | branches, books, patrons, copies, loans |

The test password is `asap-test-pw1A` for the password-protected engines. SQLite uses the file path above. For SQL Server, trust the container's local certificate if your client requires it.

Redis and Valkey use one hash per row at `api-key:local:<table>:<id>`. The router builds the owner and resource prefix, scans `<prefix>:*`, reads hashes with `HGETALL`, and uses the key suffix as the row ID. Hash values are strings and absent fields represent nulls. See [prove.mjs:113](../connectivity/prove.mjs#L113), [pool.rs:46](../../../grobase/src/data-plane-router/crates/data-plane-pool/src/redis/pool.rs#L46), and [query.rs:24](../../../grobase/src/data-plane-router/crates/data-plane-pool/src/redis/query.rs#L24).

Coverage stops at local fixtures and CLI row counts. The suite does not exercise ASAP's UI, remote connections, certificate validation, replication, failover, or load. Document and hash references are logical links, and TiDB uses its single-process UniStore backend.
