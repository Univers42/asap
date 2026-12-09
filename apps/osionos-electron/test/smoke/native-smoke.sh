#!/usr/bin/env bash
# Native-edition C15 smoke and RAM budget (groot ADR 0091 L9/L22). Builds a work copy outside the
# repo (NATIVE_SMOKE_WORK, default ${TMPDIR:-/tmp}/asap-native-smoke): the app files, the native
# renderer, native-runtime/ and Electron. Then it runs Electron under Xvfb in a container with
# its own network namespace, so a local stack already holding 127.0.0.1:4000 cannot collide.
# Prerequisites: build-native.sh (native-runtime/) and its frontend image
# osionos-electron-frontend:native (build-native.sh --dist builds it).
# Usage: bash apps/osionos-electron/test/smoke/native-smoke.sh [app|profile|mounts|files|files-db]   (exit 1 if any check FAILs)
#   app (default): the local app, signed in, CSP/CORS/errors and the RAM budget (L9/L22).
#   profile: a custom server profile cannot reach local powers or start the backend (L14/L15).
#   mounts: the backend alone (no Electron) with a SQLite file and a second Postgres attached (L17–L20).
#   files: the files-only edition (ADR 0092): no backend, pages as .omd in ~/Documents/ASAP. Needs
#     native/.generated/omdCodec.mjs and the image osionos-electron-frontend:files (VITE_API_URL=app://osionos).
#   files-db: the files edition with a Postgres sidecar attached through Ctrl+Shift+D (F14 D2/D3).
#     Also needs the router: router-runtime/data-plane-router (build-router.sh) or SMOKE_ROUTER.
set -euo pipefail
EL="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
WORK="${NATIVE_SMOKE_WORK:-${TMPDIR:-/tmp}/asap-native-smoke}"
OUT="${SMOKE_OUT:-$WORK/out}"
MODE="${1:-app}"
FRONTEND=osionos-electron-frontend:native
FILES=0; case "$MODE" in files|files-db) FILES=1;; esac
if [ "$FILES" = 1 ]; then
  FRONTEND=osionos-electron-frontend:files
  [ -f "$EL/native/.generated/omdCodec.mjs" ] || { echo "FAIL prerequisites — no omd codec: run native/build-codec.mjs"; exit 1; }
else
  [ -f "$EL/native-runtime/native/supervisor.mjs" ] || { echo "FAIL prerequisites — no native-runtime/: run build-native.sh first"; exit 1; }
fi
docker image inspect "$FRONTEND" >/dev/null 2>&1 || { echo "FAIL prerequisites — no $FRONTEND image"; exit 1; }
docker build -q -t asap-native-smoke -f "$EL/test/smoke/native.Dockerfile" "$EL/test/smoke" >/dev/null
mkdir -p "$WORK/app" "$OUT"
rsync -a --delete --exclude node_modules --exclude 'dist*' --exclude renderer --exclude native-runtime \
  --exclude .builder-home --exclude .native-cache --exclude .electron-cache "$EL/" "$WORK/app/"
rm -rf "$WORK/app/native-runtime"
rm -rf "$WORK/app/router-runtime"
[ "$FILES" = 1 ] || cp -r "$EL/native-runtime" "$WORK/app/"
cid="$(docker create "$FRONTEND")"
rm -rf "$WORK/app/renderer" && mkdir -p "$WORK/app/renderer"
docker cp "$cid:/usr/share/nginx/html/." "$WORK/app/renderer/" >/dev/null
docker rm -f "$cid" >/dev/null
run() { docker run --rm --user "$(id -u):$(id -g)" -e HOME=/tmp -e npm_config_cache=/tmp/.npm --shm-size=1g "$@"; }
if [ ! -x "$WORK/app/node_modules/electron/dist/electron" ]; then
  run -v "$WORK/app":/app -w /app asap-native-smoke npm ci --no-audit --no-fund >/dev/null
  # npm holds back install scripts it was not told to allow, electron's binary download included.
  run -v "$WORK/app":/app -w /app/node_modules/electron asap-native-smoke node install.js >/dev/null
fi
case "$MODE" in
app) set -- -e SMOKE_SCRIPT=native-smoke.mjs ;;
files) set -- -e SMOKE_SCRIPT=files-smoke.mjs -e ASAP_LOCAL_STORE=files ;;
files-db)
  router="${SMOKE_ROUTER:-$EL/router-runtime/data-plane-router}"
  [ -x "$router" ] || { echo "FAIL prerequisites — no router at $router: run build-router.sh"; exit 1; }
  install -D -m 755 "$router" "$WORK/app/router-runtime/data-plane-router"
  pg=asap-files-db-pg; pass="$(od -An -N12 -tx1 /dev/urandom | tr -d ' \n')"
  docker rm -f "$pg" >/dev/null 2>&1 || true
  trap 'docker rm -f "$pg" >/dev/null 2>&1 || true' EXIT
  docker run -d --name "$pg" -e POSTGRES_USER=smoke -e POSTGRES_PASSWORD="$pass" -e POSTGRES_DB=shop \
    public.ecr.aws/docker/library/postgres:16-alpine >/dev/null
  for _ in $(seq 60); do docker exec "$pg" pg_isready -q -U smoke -d shop -h 127.0.0.1 && break; sleep 1; done
  docker exec "$pg" psql -q -U smoke -d shop -c "CREATE TABLE inventory (id int PRIMARY KEY, item text); INSERT INTO inventory VALUES (1, 'desk'), (2, 'lamp');"
  set -- --network "container:$pg" -e SMOKE_PG_PASSWORD="$pass" -e SMOKE_SCRIPT=files-db-smoke.mjs -e ASAP_LOCAL_STORE=files ;;
profile) set -- -e SMOKE_SCRIPT=native-profile-smoke.mjs -e SMOKE_SERVE_PORT=8099 \
  -e SMOKE_PROFILE='{"active":"custom","custom":"http://127.0.0.1:8099"}' ;;
mounts) run -e SMOKE_OUT=/out -v "$WORK/app":/app -v "$EL/test/smoke":/smoke:ro -v "$OUT":/out \
  asap-native-smoke node /smoke/native-mounts-smoke.mjs; exit ;;
*) echo "usage: $0 [app|profile|mounts|files|files-db]" >&2; exit 2 ;;
esac
run "$@" -e SMOKE_OUT=/out -e NATIVE_SMOKE_BUDGET_MIB="${NATIVE_SMOKE_BUDGET_MIB:-800}" \
  -v "$WORK/app":/app -v "$EL/test/smoke":/smoke:ro -v "$OUT":/out asap-native-smoke bash /smoke/native-entry.sh
