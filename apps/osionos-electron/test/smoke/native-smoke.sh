#!/usr/bin/env bash
# Files-edition smokes (groot ADR 0092, F14 ruling D4). Builds a work copy outside the repo
# (NATIVE_SMOKE_WORK, default ${TMPDIR:-/tmp}/asap-native-smoke): the app files, the files renderer
# and Electron. Then it runs Electron under Xvfb in a container with its own network namespace.
# Prerequisites: native/.generated/omdCodec.mjs (native/build-codec.mjs) and the image
# osionos-electron-frontend:files (VITE_API_URL=app://osionos), and the folder view app://files
# serves, as build.sh step 2c builds it (scripts/docker-run.sh build-editor in the app).
# Usage: bash apps/osionos-electron/test/smoke/native-smoke.sh [files|files-db|rows|board-memory|profile|machines|menus]   (exit 1 if any check FAILs, 3 = SKIP: another smoke runs, WB58)
#   files (default): no backend, pages as .omd in ~/Documents/ASAP, the RAM budget.
#   files-db: a Postgres sidecar attached through Ctrl+Shift+D (F14 D2/D3). Also needs the router:
#     router-runtime/data-plane-router (build-router.sh) or SMOKE_ROUTER.
#   rows: SMOKE_ROWS (default 100000) row pages in one workspace; the RAM budget with them listed (RW8).
#   board-memory: SMOKE_ROWS (default 20000) pages and a board at the scene limit opened BOARD_OPENS
#     (default 40) times; what the board adds to the RAM and the engine's memory growth (ruling
#     embedded-brain-board LF2 LG1). Opt-in: it leaves a large board's memory in the app.
#   profile: a custom server profile cannot reach local powers or start the router (L14/L15).
#   machines: machines over SSH against private sshds beside the app (ruling machines-ssh, row S).
#     Needs the router too (machines are served only with it); screenshots go to NATIVE_SMOKE_SHOTS
#     (default $OUT/shots).
#   menus: main's native right-click menus at the X pointer (no ASAP_FRAME_MENUS; the files and
#     machines modes set it so their CDP presses keep the frames' own menus), and Monaco's Paste.
set -euo pipefail
EL="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
# WB58 (workbench ruling): PSS read beside another smoke is not this build's number, so a busy host
# is a SKIP (exit 3), never a PASS. Another smoke = a running asap-native-smoke-* container, or a
# native-smoke.sh process that is not this one, one of its parents (a watchdog) or its subshells.
# Caveat: a smoke started by other means (an Electron run outside this script) goes unseen.
lineage() { local pid=$1; while [ "${pid:-0}" -gt 1 ]; do printf ' %s' "$pid"; pid="$(awk '{print $4}' "/proc/$pid/stat" 2>/dev/null)"; done; echo ' '; }
busy_host() {
  local mine others containers
  mine="$(lineage $$)"
  others="$(pgrep -f 'native-smoke\.sh' | while read -r p; do [[ "$mine" == *" $p "* || "$(lineage "$p")" == *" $$ "* ]] || printf '%s ' "$p"; done)"
  containers="$(docker ps --filter name=asap-native-smoke- --format '{{.Names}}' | tr '\n' ' ')"
  [ -z "$others$containers" ] && { echo "preflight quiet host — no other smoke process or container"; return 1; }
  echo "SKIP quiet-host — another smoke runs: processes [${others% }] containers [${containers% }]"
}
if busy_host; then exit 3; fi
WORK="${NATIVE_SMOKE_WORK:-${TMPDIR:-/tmp}/asap-native-smoke}"
OUT="${SMOKE_OUT:-$WORK/out}"
MODE="${1:-files}"
# NATIVE_SMOKE_FRONTEND: another renderer image (a branch's build) without retagging :files.
FRONTEND="${NATIVE_SMOKE_FRONTEND:-osionos-electron-frontend:files}"
# NATIVE_SMOKE_EDITOR: that folder view's build (build/editor of the renderer checkout).
EDITOR="${NATIVE_SMOKE_EDITOR:-$EL/../osionos/app/build/editor}"
[ -f "$EL/native/.generated/omdCodec.mjs" ] || { echo "FAIL prerequisites — no omd codec: run native/build-codec.mjs"; exit 1; }
docker image inspect "$FRONTEND" >/dev/null 2>&1 || { echo "FAIL prerequisites — no $FRONTEND image"; exit 1; }
[ -f "$EDITOR/index.html" ] || { echo "FAIL prerequisites — no folder view at $EDITOR: run build-editor"; exit 1; }
docker build -q -t asap-native-smoke -f "$EL/test/smoke/native.Dockerfile" "$EL/test/smoke" >/dev/null
mkdir -p "$WORK/app" "$OUT"
rsync -a --delete --exclude node_modules --exclude 'dist*' --exclude renderer \
  --exclude .builder-home --exclude .native-cache --exclude .electron-cache "$EL/" "$WORK/app/"
rm -rf "$WORK/app/router-runtime"
cid="$(docker create "$FRONTEND")"
rm -rf "$WORK/app/renderer" && mkdir -p "$WORK/app/renderer"
docker cp "$cid:/usr/share/nginx/html/." "$WORK/app/renderer/" >/dev/null
docker rm -f "$cid" >/dev/null
cp -R "$EDITOR" "$WORK/app/renderer/editor"
run() { docker run --rm --user "$(id -u):$(id -g)" -e HOME=/tmp -e npm_config_cache=/tmp/.npm --shm-size=1g "$@"; }
install_router() {
  local router="${SMOKE_ROUTER:-$EL/router-runtime/data-plane-router}"
  [ -x "$router" ] || { echo "FAIL prerequisites — no router at $router: run build-router.sh"; exit 1; }
  install -D -m 755 "$router" "$WORK/app/router-runtime/data-plane-router"
}
# The smoke container is named so a timeout or Ctrl+C that kills this script still removes it.
name="asap-native-smoke-$MODE-$$" pg=""
cleanup() { docker rm -f "$name" ${pg:+"$pg"} >/dev/null 2>&1 || true; }
trap cleanup EXIT
trap 'exit 143' TERM INT
if [ ! -x "$WORK/app/node_modules/electron/dist/electron" ]; then
  run -v "$WORK/app":/app -w /app asap-native-smoke npm ci --no-audit --no-fund >/dev/null
  # npm holds back install scripts it was not told to allow, electron's binary download included.
  run -v "$WORK/app":/app -w /app/node_modules/electron asap-native-smoke node install.js >/dev/null
fi
case "$MODE" in
files)
  shots="${NATIVE_SMOKE_SHOTS:-$OUT/shots}" && mkdir -p "$shots"
  set -- -v "$shots":/shots -e SMOKE_SHOTS=/shots -e SMOKE_DISK=1 -e SMOKE_SCRIPT=files-smoke.mjs -e ASAP_LOCAL_STORE=files -e ASAP_GIT_WRITE=1 -e ASAP_FRAME_MENUS=1 \
    -e FILES_DEV_B0_MIB="${FILES_DEV_B0_MIB:-}" ;;
files-db)
  install_router
  pg=asap-files-db-pg; pass="$(od -An -N12 -tx1 /dev/urandom | tr -d ' \n')"
  docker rm -f "$pg" >/dev/null 2>&1 || true
  docker run -d --name "$pg" -e POSTGRES_USER=smoke -e POSTGRES_PASSWORD="$pass" -e POSTGRES_DB=shop \
    public.ecr.aws/docker/library/postgres:16-alpine >/dev/null
  for _ in $(seq 60); do docker exec "$pg" pg_isready -q -U smoke -d shop -h 127.0.0.1 && break; sleep 1; done
  docker exec "$pg" psql -q -U smoke -d shop -c "CREATE TABLE inventory (id int PRIMARY KEY, item text); INSERT INTO inventory VALUES (1, 'desk'), (2, 'lamp');"
  set -- --network "container:$pg" -e SMOKE_PG_PASSWORD="$pass" -e SMOKE_SCRIPT=files-db-smoke.mjs -e ASAP_LOCAL_STORE=files ;;
rows) set -- -e SMOKE_SCRIPT=rows-smoke.mjs -e SMOKE_ROWS="${SMOKE_ROWS:-100000}" -e ASAP_LOCAL_STORE=files ;;
board-memory) set -- -e SMOKE_SCRIPT=board-memory-smoke.mjs -e SMOKE_ROWS="${SMOKE_ROWS:-20000}" -e BOARD_OPENS="${BOARD_OPENS:-40}" -e ASAP_LOCAL_STORE=files ;;
profile) set -- -e SMOKE_SCRIPT=native-profile-smoke.mjs -e SMOKE_SERVE_PORT=8099 \
  -e SMOKE_PROFILE='{"active":"custom","custom":"http://127.0.0.1:8099"}' -e ASAP_LOCAL_STORE=files ;;
machines)
  install_router
  shots="${NATIVE_SMOKE_SHOTS:-$OUT/shots}" && mkdir -p "$shots"
  # SMOKE_DISK: This computer's granted folders, one end of the computer-machine drags (MW83).
  set -- -v "$shots":/shots -e SMOKE_SHOTS=/shots -e SMOKE_SCRIPT=machines-smoke.mjs -e SMOKE_DISK=1 -e ASAP_LOCAL_STORE=files -e ASAP_FRAME_MENUS=1 ;;
menus)
  shots="${NATIVE_SMOKE_SHOTS:-$OUT/shots}" && mkdir -p "$shots"
  set -- -v "$shots":/shots -e SMOKE_SHOTS=/shots -e SMOKE_DISK=1 -e SMOKE_SCRIPT=menus-smoke.mjs -e ASAP_LOCAL_STORE=files ;;
*) echo "usage: $0 [files|files-db|rows|board-memory|profile|machines|menus]" >&2; exit 2 ;;
esac
# In the background so a TERM reaches the trap at once instead of after the container ends.
# /support sits beside /smoke because machines-fixture.mjs loads ../support/sshd-fixture.js.
run --name "$name" "$@" -e SMOKE_OUT=/out -e NATIVE_SMOKE_BUDGET_MIB="${NATIVE_SMOKE_BUDGET_MIB:-800}" \
  -v "$WORK/app":/app -v "$EL/test/smoke":/smoke:ro -v "$EL/test/support":/support:ro -v "$OUT":/out asap-native-smoke bash /smoke/native-entry.sh &
wait "$!"
