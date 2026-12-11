#!/usr/bin/env bash
set -euo pipefail

cd -- "$(dirname -- "${BASH_SOURCE[0]}")"
compose=(docker compose --project-name asapdata --file compose.yml)
password=asap-test-pw1A
sqlite_file=/mnt/storage/dlesieur/asapdata/library.db

exec_service() {
    timeout 90 "${compose[@]}" exec -T "$@"
}

td_mysql() {
    exec_service -e "MYSQL_PWD=$1" tidb /opt/mysql/loader --library-path /opt/mysql/lib \
        /opt/mysql/mysql --protocol=tcp -h 127.0.0.1 -P 4000 \
        --batch --skip-column-names --default-character-set=utf8mb4 "${@:2}"
}

sql() {
    local engine=$1
    shift
    local -a options=()
    case "$engine" in
        postgres)
            exec_service -e "PGPASSWORD=$password" postgres psql -h localhost -U asap -d asapdata \
                -X -qAt -v ON_ERROR_STOP=1 "$@" ;;
        mysql|mariadb)
            if [[ $engine == mariadb ]]; then options=(--skip-ssl); fi
            exec_service -e "MYSQL_PWD=$password" "$engine" "$engine" --protocol=tcp -h 127.0.0.1 \
                -u asap "${options[@]}" --batch --skip-column-names --default-character-set=utf8mb4 asapdata "$@" ;;
        mssql)
            exec_service -e "SQLCMDPASSWORD=$password" mssql /opt/mssql-tools18/bin/sqlcmd \
                -S localhost -U sa -d asapdata -C -b -h -1 -W "$@" ;;
        cockroach)
            exec_service cockroach /cockroach/cockroach sql --insecure --host=localhost \
                --user=asap --database=asapdata --format=tsv "$@" ;;
        tidb) td_mysql "$password" -u asap asapdata "$@" ;;
        sqlite) timeout 90 sqlite3 -batch -bail "$sqlite_file" "$@" ;;
    esac
}

mongo() {
    local engine=$1 auth=admin
    local -a environment=()
    shift
    if [[ $engine == ferretdb ]]; then
        auth=asapdata
        environment=(-e HOME=/state)
    fi
    exec_service "${environment[@]}" "$engine" mongosh \
        "mongodb://asap:$password@127.0.0.1/asapdata?authSource=$auth" --quiet "$@"
}

kv() {
    local engine=$1
    shift
    exec_service -e "REDISCLI_AUTH=$password" "$engine" "${engine}-cli" --user asap "$@"
}

bootstrap() {
    exec_service -e "SQLCMDPASSWORD=$password" mssql /opt/mssql-tools18/bin/sqlcmd \
        -S localhost -U sa -C -b <<SQL
IF DB_ID('asapdata') IS NULL CREATE DATABASE asapdata;
GO

SQL
    exec_service cockroach /cockroach/cockroach sql --insecure --host=localhost <<'SQL'
CREATE DATABASE IF NOT EXISTS asapdata;
CREATE USER IF NOT EXISTS asap;
ALTER DATABASE asapdata OWNER TO asap;
GRANT ALL ON SCHEMA asapdata.public TO asap;
SQL
    local root_password=$password
    if ! td_mysql "$root_password" -u root -e 'SELECT 1' >/dev/null 2>&1; then
        root_password=
    fi
    td_mysql "$root_password" -u root <<SQL
CREATE DATABASE IF NOT EXISTS asapdata;
CREATE USER IF NOT EXISTS 'asap'@'%' IDENTIFIED BY '$password';
GRANT ALL PRIVILEGES ON asapdata.* TO 'asap'@'%';
ALTER USER 'root'@'%' IDENTIFIED BY '$password';
SQL
}

up() {
    timeout 900 "${compose[@]}" up -d --build --wait --wait-timeout 285
    timeout 30 node generate.mjs
    mkdir -p -- "${sqlite_file%/*}"
    bootstrap
    local manifest engine tables output
    manifest=$(timeout 15 node generate.mjs --manifest)
    while read -r engine tables; do
        printf 'Seeding %s (%s)\n' "$engine" "$tables"
        case "$engine" in
            mongodb|ferretdb) mongo "$engine" --file /dev/stdin < "generated/$engine.js" ;;
            redis|valkey) kv "$engine" --pipe --pipe-timeout 30 < "generated/$engine.resp" ;;
            mssql) { printf 'SET NOCOUNT ON;\nGO\n'; cat "generated/$engine.sql"; } | sql "$engine" ;;
            cockroach)
                if ! output=$(sql "$engine" < "generated/$engine.sql"); then
                    printf '%s\n' "$output" >&2
                    return 1
                fi ;;
            *) sql "$engine" < "generated/$engine.sql" ;;
        esac
    done <<< "$manifest"
}

verify_sql() {
    local engine=$1
    shift
    local entry query=
    for entry in "$@"; do
        query+="SELECT COUNT(*) AS row_count FROM ${entry%=*};"$'\n'
    done
    if [[ $engine == mssql ]]; then query="SET NOCOUNT ON; $query"; fi
    local -a options=()
    if [[ $engine == sqlite ]]; then options=(-readonly); fi
    printf '%s\n' "$query" | sql "$engine" "${options[@]}" | awk '/^[[:space:]]*[0-9]+[[:space:]]*$/ {print $1}'
}

verify_mongo() {
    local engine=$1 entry script=
    shift
    for entry in "$@"; do
        script+="print(db.getCollection('${entry%=*}').countDocuments({}));"
    done
    mongo "$engine" --eval "$script"
}

verify_kv() {
    local engine=$1 entry
    shift
    local script='
        local cursor = "0"
        local seen = {}
        local count = 0
        repeat
            local page = redis.call("SCAN", cursor, "MATCH", ARGV[1], "COUNT", 500, "TYPE", "hash")
            cursor = page[1]
            for _, key in ipairs(page[2]) do
                if not seen[key] then
                    seen[key] = true
                    count = count + 1
                end
            end
        until cursor == "0"
        return count'
    for entry in "$@"; do
        kv "$engine" --raw EVAL "$script" 0 "api-key:local:${entry%=*}:*" || return
    done
}

verify() {
    local manifest engine entry port=56000 display observed value result=0 index
    local -a fields entries actual
    manifest=$(timeout 15 node generate.mjs --manifest)
    while read -r -a fields; do
        engine=${fields[0]}
        entries=("${fields[@]:1}")
        ((port += 1))
        display=$port
        if [[ $engine == sqlite ]]; then display='file'; fi
        local method=verify_sql
        case "$engine" in
            mongodb|ferretdb) method=verify_mongo ;;
            redis|valkey) method=verify_kv ;;
        esac
        if ! observed=$("$method" "$engine" "${entries[@]}" </dev/null); then
            result=1
        fi
        mapfile -t actual <<< "$observed"
        if (( ${#actual[@]} != ${#entries[@]} )); then result=1; fi
        printf '%s %s' "$engine" "$display"
        index=0
        for entry in "${entries[@]}"; do
            value=${actual[index]:-error}
            if [[ ! $value =~ ^[0-9]+$ ]]; then value=error; result=1
            elif (( value < ${entry#*=} )); then result=1
            fi
            printf ' %s=%s' "${entry%=*}" "$value"
            ((index += 1))
        done
        printf '\n'
    done <<< "$manifest"
    if (( port != 56011 )); then result=1; fi
    return "$result"
}

case "${1:-}" in
    up) up ;;
    verify) verify ;;
    down) timeout 120 "${compose[@]}" down -v ;;
    *) printf 'Usage: %s {up|verify|down}\n' "$0" >&2; exit 2 ;;
esac
