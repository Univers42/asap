#!/usr/bin/env bash
# Re-runs a dispatched ASAP Local release whose only failures are jobs GitHub never gave a runner
# (asap #255: macOS arm64 jobs are cancelled with "The job was not acquired by Runner of type hosted
# even after multiple attempts", and publish is skipped after them). It re-runs the failed and
# cancelled jobs (publish follows them), waits for that attempt to end, and checks again, until the
# run passes, fails for another reason, or reaches attempt MAX_ATTEMPT.
#   GH_TOKEN=… REPO=owner/name release-retry.sh RUN_ID      (.github/workflows/osionos-desktop-release-retry.yml)
#   release-retry.sh --verdict < jobs.json                   (the decision alone, for tests)
# Caveat: a starved job is recognised by its annotation's wording. If GitHub rewords it, nothing is
# re-run and the release stays as it is today (re-run it by hand). A run that also failed for any
# other reason is never re-run, so a real failure is not retried into a pass.
set -euo pipefail

STARVED='was not acquired by Runner'
MAX_ATTEMPT=${MAX_ATTEMPT:-5}
POLL_S=${POLL_S:-60}

# stdin: [{name, conclusion, starved}] for one attempt. stdout: "rerun" or "stop: <why>".
verdict() {
  jq -r '[.[] | select(.conclusion != "success" and .conclusion != "skipped")] as $bad
    | if ($bad | length) == 0 then "stop: nothing failed"
      elif all($bad[]; .starved) then "rerun"
      else "stop: " + ([$bad[] | select(.starved | not) | "\(.name) \(.conclusion)"] | join(", ")) end'
}

# The jobs of the run's latest attempt, each with whether GitHub said it found no runner for it.
jobs_of() {
  local run=$1 attempt=$2 job id conclusion
  gh api "repos/$REPO/actions/runs/$run/attempts/$attempt/jobs" --paginate --jq '.jobs[] | {id, name, conclusion}' |
    while IFS= read -r job; do
      id=$(jq -r .id <<<"$job")
      conclusion=$(jq -r .conclusion <<<"$job")
      if [ "$conclusion" = cancelled ] && gh api "repos/$REPO/check-runs/$id/annotations" --jq '.[].message' | grep -qF "$STARVED"; then
        jq -c '. + {starved: true}' <<<"$job"
      else
        jq -c '. + {starved: false}' <<<"$job"
      fi
    done | jq -s .
}

main() {
  local run=${1:?usage: release-retry.sh RUN_ID} attempt status said
  : "${REPO:?set REPO=owner/name}"
  while :; do
    read -r attempt status < <(gh api "repos/$REPO/actions/runs/$run" --jq '"\(.run_attempt) \(.status)"')
    if [ "$status" != completed ]; then sleep "$POLL_S"; continue; fi
    said=$(jobs_of "$run" "$attempt" | verdict)
    echo "run $run attempt $attempt: $said"
    [ "$said" = rerun ] || return 0
    if [ "$attempt" -ge "$MAX_ATTEMPT" ]; then echo "attempt $attempt is the last one allowed; re-run it by hand"; return 1; fi
    gh run rerun "$run" --failed -R "$REPO"
    # The new attempt shows up as queued a moment after the request.
    until [ "$(gh api "repos/$REPO/actions/runs/$run" --jq .run_attempt)" -gt "$attempt" ]; do sleep 5; done
  done
}

if [ "${1:-}" = --verdict ]; then verdict; elif [[ ${BASH_SOURCE[0]} == "$0" ]]; then main "$@"; fi
