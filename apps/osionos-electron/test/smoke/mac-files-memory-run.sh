#!/bin/bash
# Runs on the Mac (WB66): RUNS memory runs (WB60–WB63) then one speed run (WB50) of the files
# edition, each on a fresh test copy unpacked from ZIP under ~/.asap-test/wb66, its own data dir
# and a throwaway granted folder. The owner's installed app, its data and ~/Documents are never
# touched; every test copy quits by its main pid. Logs stay in ~/.asap-test/wb66/logs.
# usage: mac-files-memory-run.sh ZIP [RUNS] [PORT]
# Caveat: the Mac is not checked for other load the way WB58 checks the Linux host; each run logs
# the load average so a busy run can be set aside by hand.
set -euo pipefail

W="$HOME/.asap-test/wb66"
SCRATCH_HOME="${W:?}/scratch-home"
NODE="$HOME/.asap-test/node/bin/node"
DRIVER="$W/smoke/mac-files-memory.mjs"
MAIN='[.]asap-test/wb66/app/osionos.app/Contents/MacOS/osionos'
MIN_FREE_GIB=10
zip="${1:?usage: mac-files-memory-run.sh ZIP [RUNS] [PORT]}"
runs="${2:-3}"
port="${3:-9335}"

die() { echo "mac-files-memory: $*" >&2; exit 2; }

# Quit the wb66 copy by its main pid; SIGKILL only what is still there 15 s later (a keychain
# prompt can hold a SIGTERM).
quit_copy() {
  local pids
  pids=$(pgrep -f "$MAIN" || true)
  [ -z "$pids" ] && return 0
  for pid in $pids; do kill "$pid" 2>/dev/null || true; done
  for _ in $(seq 1 15); do
    pgrep -f '[.]asap-test/wb66/app/' >/dev/null || return 0
    sleep 1
  done
  pgrep -f '[.]asap-test/wb66/app/' | xargs kill -KILL 2>/dev/null || true
}

clean_up() {
  quit_copy
  rm -rf "${W:?}/app" "${W:?}"/ud-* "${SCRATCH_HOME:?}"
  df -h "$HOME" | tail -1
}

# One fresh launch: data dir and folder written, offers quieted, app started and answering CDP.
launch() {
  local ud="$1"
  rm -rf "${ud:?}" "${SCRATCH_HOME:?}" && mkdir -p "$ud" "$SCRATCH_HOME"
  "$NODE" "$HOME/.asap-test/mac-quiet-offers.mjs" "$ud"
  HOME="$SCRATCH_HOME" "$NODE" "$DRIVER" fixture "$ud"
  open -g -n "$W/app/osionos.app" --args --remote-debugging-port="$port" --user-data-dir="$ud"
  for _ in $(seq 1 60); do
    curl -fsS "http://127.0.0.1:$port/json/list" >/dev/null 2>&1 && return 0
    sleep 1
  done
  die "the test copy never answered on port $port"
}

# One driver run against a fresh copy; its log keeps every PASS/FAIL/INFO line.
run_once() {
  local mode="$1" n="$2" log="$W/logs/$1-$2.log"
  launch "$W/ud-$n"
  echo "== $mode $n $(date -u +%FT%TZ) load $(sysctl -n vm.loadavg)" | tee "$log"
  mkdir -p "$W/shots/$1-$2"
  HOME="$SCRATCH_HOME" SMOKE_SHOTS="$W/shots/$1-$2" SMOKE_CDP_PORT="$port" SMOKE_MAC_APP="/.asap-test/wb66/app/" "$NODE" "$DRIVER" "$mode" | tee -a "$log" || echo "$mode $n: driver exit $?" | tee -a "$log"
  quit_copy
}

[ -f "$zip" ] || die "no zip at $zip"
if [ ! -x "$NODE" ] || [ ! -f "$DRIVER" ]; then die "node or the driver is missing under ~/.asap-test"; fi
free=$(df -g "$HOME" | awk 'NR == 2 { print $4 }')
[ "$free" -ge "$MIN_FREE_GIB" ] || die "only ${free} GiB free, need ${MIN_FREE_GIB}"
pgrep -f "$MAIN" >/dev/null && die "a wb66 test copy is already running; quit it first"

trap clean_up EXIT
mkdir -p "$W/logs" && rm -f "${W:?}"/logs/*.log
rm -rf "${W:?}/app" && mkdir -p "$W/app"
ditto -x -k "$zip" "$W/app"
xattr -dr com.apple.quarantine "$W/app/osionos.app" 2>/dev/null || true
/usr/libexec/PlistBuddy -c "Print :CFBundleShortVersionString" "$W/app/osionos.app/Contents/Info.plist"

for n in $(seq 1 "$runs"); do run_once memory "$n"; done
run_once speed 1
echo "== medians (WB59: a spread over 40 MiB means two more runs)"
"$NODE" "$DRIVER" median "$W"/logs/memory-*.log || true
echo "== speed"
grep -E '^(PASS|FAIL) wb50' "$W/logs/speed-1.log" || echo "no wb50 lines"
