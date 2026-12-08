#!/usr/bin/env bats
# folder-, wiki- and code-surface each DROP+ADD the whole osionos_pages_surface_check. By name
# `code` sorts first, so a fresh database applied wiki last and lost 'code' (IDE dev files then
# failed with 23514). `order` needs no database; these pin the two placement rules.
#
# Run: docker run --rm -v "$PWD:/code" -w /code bats/bats:1.11.1 scripts/tests/apply-models-order.bats

setup() {
  REPO=$(cd "$BATS_TEST_DIRNAME/../.." && pwd)
  cd "$REPO" || return 1
}

position_of() { sh scripts/apply-models.sh order | grep -n "/$1\$" | cut -d: -f1; }

@test "code-surface runs after folder- and wiki-surface" {
  code=$(position_of osionos-code-surface-migration.sql)
  [ "$code" -gt "$(position_of osionos-folder-surface-migration.sql)" ]
  [ "$code" -gt "$(position_of osionos-wiki-surface-migration.sql)" ]
}

@test "users-pii-grants is last and every model is listed once" {
  run sh scripts/apply-models.sh order
  [ "$status" -eq 0 ]
  [ "${lines[-1]}" = "models/users-pii-grants-migration.sql" ]
  [ "${#lines[@]}" -eq "$(find models -maxdepth 1 -name '*.sql' | wc -l)" ]
}
