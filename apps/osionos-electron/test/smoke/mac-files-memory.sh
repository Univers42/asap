#!/bin/bash
# Host side of WB66: copies the smoke modules to the Mac and runs mac-files-memory-run.sh there
# against ZIP, then brings the logs back to ./mac-files-memory-logs. ZIP is a path on the Mac
# (~/.asap-test/osionos-X-arm64-mac.zip), or a local file, which is copied over first.
# usage: mac-files-memory.sh ZIP [RUNS] [PORT]
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REMOTE=.asap-test/wb66
zip="${1:?usage: mac-files-memory.sh ZIP [RUNS] [PORT]}"
runs="${2:-3}"
port="${3:-9335}"

ssh -n mac "mkdir -p $REMOTE/smoke"
scp -q "$HERE"/*.mjs "$HERE/mac-files-memory-run.sh" "mac:$REMOTE/smoke/"
if [ -f "$zip" ]; then
  scp -q "$zip" "mac:$REMOTE/$(basename "$zip")"
  zip="$REMOTE/$(basename "$zip")"
fi
rc=0
ssh -n mac "bash $REMOTE/smoke/mac-files-memory-run.sh $(printf '%q' "$zip") $runs $port" || rc=$?
mkdir -p mac-files-memory-logs
scp -q "mac:$REMOTE/logs/*.log" mac-files-memory-logs/ || true
scp -q -r "mac:$REMOTE/shots" mac-files-memory-logs/ || true
exit "$rc"
