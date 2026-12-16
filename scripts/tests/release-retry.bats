#!/usr/bin/env bats
# release-retry.sh re-runs a release only when every job that did not pass is one GitHub never gave
# a runner (asap #255). The job lists are the shape jobs_of prints; the first is release 0.6.93's
# second attempt as the API gave it on 2026-12-16 (run 49845116504). No network.
#   bats scripts/tests/release-retry.bats      (needs jq: the Fresh-Machine bats step installs it)

setup() {
  SCRIPT="$BATS_TEST_DIRNAME/../release-retry.sh"
}

verdict() { bash "$SCRIPT" --verdict <<<"$1"; }

@test "a release whose only failure is a starved macOS job is re-run" {
  run verdict '[{"name":"package (macos-latest)","conclusion":"cancelled","starved":true},
    {"name":"renderer","conclusion":"success","starved":false},
    {"name":"package (ubuntu-22.04)","conclusion":"success","starved":false},
    {"name":"package (windows-latest)","conclusion":"success","starved":false},
    {"name":"publish","conclusion":"skipped","starved":false}]'
  [ "$status" -eq 0 ]
  [ "$output" = rerun ]
}

@test "a starved job beside a real failure is not re-run, and the failure is named" {
  run verdict '[{"name":"package (macos-latest)","conclusion":"cancelled","starved":true},
    {"name":"package (ubuntu-22.04)","conclusion":"failure","starved":false},
    {"name":"publish","conclusion":"skipped","starved":false}]'
  [ "$output" = "stop: package (ubuntu-22.04) failure" ]
}

@test "a job cancelled by a person (no starved annotation) is not re-run" {
  run verdict '[{"name":"package (macos-latest)","conclusion":"cancelled","starved":false}]'
  [ "$output" = "stop: package (macos-latest) cancelled" ]
}

@test "a passed release is left alone" {
  run verdict '[{"name":"renderer","conclusion":"success","starved":false},{"name":"publish","conclusion":"success","starved":false}]'
  [ "$output" = "stop: nothing failed" ]
}
