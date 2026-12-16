#!/usr/bin/env bash
# ===========================================================================
# Build the native osionos desktop app with ELECTRON (.deb + .AppImage).
# Chromium renderer -> fast on every OS (unlike Tauri's WebKitGTK on Linux).
#
#   bash apps/osionos-electron/build.sh            # FULL edition (HTTPS, BaaS-wired)
#   bash apps/osionos-electron/build.sh --local    # LOCAL edition (HTTP :4000, lean
#                                                  # backend, no mini-baas) -> dist-local/
#   bash apps/osionos-electron/build.sh --files    # FILES edition (groot ADR 0092): the
#                                                  # workspace is .omd files, no backend
#                                                  # process at all -> dist-files/
#   OSIONOS_DESKTOP_API_URL=https://<host>.<tailnet>.ts.net:10000 \
#   OSIONOS_DESKTOP_BAAS_URL=https://<host>.<tailnet>.ts.net OSIONOS_DESKTOP_ENV_FILE=.env.local \
#   bash apps/osionos-electron/build.sh            # FULL edition against a data center
#                                                  # elsewhere: starts nothing locally
#   add --renderer-only -> stop after the renderer is extracted (smoke harness)
#   add --win   -> also/only build a Windows .exe (NSIS) via the wine builder image
#   add --all   -> build Linux (.deb/.AppImage) AND Windows (.exe) in one pass
#   e.g.  bash apps/osionos-electron/build.sh --local --all
#
# 1. Build the STANDALONE osionos frontend (offline-capable, base=./).
# 2. Extract the dist into renderer/ (the app's own top bar is the window's chrome).
# 3. Package with electron-builder inside a container (no host Node).
# Install:  sudo bash apps/osionos-electron/install-app.sh   (full)
#           bash apps/osionos-electron/local-edition/install.sh  (local edition)
# ===========================================================================
set -euo pipefail
REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
cd "$REPO"
EL="apps/osionos-electron"

# ---- edition: full (default) or local (--local) ---------------------------
# ---- platform: linux (default), --win (Windows .exe), --all (both) ---------
# Windows cross-builds from Linux via electron-builder's wine image; the
# Windows app still needs the Docker backend (Docker Desktop / WSL2) at runtime.
EDITION="full"; PLATFORM="linux"; RENDERER_ONLY=0
for a in "$@"; do case "$a" in
  --local|local)      EDITION="local";;
  --files|files)      EDITION="files";;
  --win|--windows)    PLATFORM="win";;
  --all|--all-os)     PLATFORM="all";;
  --renderer-only)    RENDERER_ONLY=1;;
esac; done
case "$PLATFORM" in
  win) BUILDER_IMG="electronuserland/builder:wine"; DIST_SCRIPT="dist:win";;
  all) BUILDER_IMG="electronuserland/builder:wine"; DIST_SCRIPT="dist:all";;
  *)   BUILDER_IMG="electronuserland/builder:latest"; DIST_SCRIPT="dist";;
esac
VER="$(sed -n 's/.*"version": *"\([^"]*\)".*/\1/p' "$EL/package.json" | head -1)"

LOCAL_STORE=""
if [ "$EDITION" = "files" ]; then
  # FILES edition: the app talks to app://osionos/api, answered inside the Electron process
  # from the workspace folders (desktop-files-edition.js); nothing listens on a port.
  API_URL="app://osionos"; BAAS_URL=""; LOCAL_STORE="files"
  B_API_KEY=""; B_KONG_KEY=""; B_EDGES_DB=""; B_EDGES_TBL=""; B_RESOURCES=""
  B_GENERATORS=""; B_NOTES_TBL=""; B_OVERLAY_TBL=""; B_SBV2=""
  FE_TAG="osionos-electron-frontend:files"; OUT_DIR="dist-files"
  DIST_EXTRA="-- --config.directories.output=dist-files --config.extraMetadata.version=${VER}-files"
  echo "  ▶ FILES edition — workspace folders of .omd files, no backend process."
elif [ "$EDITION" = "local" ]; then
  # LOCAL edition: HTTP loopback to the lean bridge. NO mini-baas — the Second Brain
  # graph runs from the note layer (bridge /api/graph/pages) and Database mode from
  # local pages (WorkspaceDatabaseBlock); empty VITE_BAAS_* keeps it from ever calling
  # the absent query-router. Real local login (portal) against the local auth-gateway.
  API_URL="http://localhost:4000"; BAAS_URL=""
  B_API_KEY=""; B_KONG_KEY=""; B_EDGES_DB=""; B_EDGES_TBL=""; B_RESOURCES=""
  B_GENERATORS=""; B_NOTES_TBL=""; B_OVERLAY_TBL=""; B_SBV2=""
  FE_TAG="osionos-electron-frontend:local"; OUT_DIR="dist-local"
  DIST_EXTRA="-- --config.directories.output=dist-local --config.extraMetadata.version=${VER}-local"
  echo "  ▶ LOCAL edition — HTTP http://localhost:4000, lean backend, no mini-baas."
else
  # The FULL bundle bakes the BaaS auth + graph wiring from the local .env (.env is
  # dockerignored, so pass it explicitly as build-args). For a grobase elsewhere, point
  # OSIONOS_DESKTOP_ENV_FILE at ./.env.local: `make link` derives its keys from that grobase.
  ENV_FILE="${OSIONOS_DESKTOP_ENV_FILE:-apps/osionos/app/.env}"
  baas_env() { [ -f "$ENV_FILE" ] && sed -n "s|^$1=||p" "$ENV_FILE" | head -1; }
  B_API_KEY="$(baas_env VITE_BAAS_API_KEY)"; B_KONG_KEY="$(baas_env VITE_BAAS_KONG_KEY)"
  B_EDGES_DB="$(baas_env VITE_BAAS_EDGES_DB_ID)"; B_EDGES_TBL="$(baas_env VITE_BAAS_EDGES_TABLE)"
  B_RESOURCES="$(baas_env VITE_BAAS_GRAPH_RESOURCES)"; B_GENERATORS="$(baas_env VITE_BAAS_GRAPH_GENERATORS)"
  B_NOTES_TBL="$(baas_env VITE_BAAS_NOTES_TABLE)"; B_OVERLAY_TBL="$(baas_env VITE_BAAS_OVERLAY_TABLE)"
  B_SBV2="$(baas_env VITE_SECOND_BRAIN_V2)"
  # OSIONOS_DESKTOP_API_URL (the bridge) and OSIONOS_DESKTOP_BAAS_URL (grobase) aim the app at
  # a data center elsewhere, e.g. the tailnet one; unset keeps the local stack.
  API_URL="${OSIONOS_DESKTOP_API_URL:-https://localhost:4000}"; BAAS_URL="app://osionos/__baas"
  FE_TAG="osionos-electron-frontend:latest"; OUT_DIR="dist"; DIST_EXTRA=""
  if [ -z "$B_API_KEY" ] || [ -z "$B_KONG_KEY" ]; then
    echo "  ⚠️  BaaS keys missing in $ENV_FILE — the graph/database will show 'no nodes'."
  else
    echo "  ✓ baking BaaS keys (api=${B_API_KEY:0:8}…, kong set, edges_db=${B_EDGES_DB:0:8}…)"
  fi
fi

# main.js reads the grobase URL from here at launch. Written on every build, so a local build
# never inherits a previous remote one; the pattern keeps the value safe inside the JSON string.
BAKED_BAAS_URL="${OSIONOS_DESKTOP_BAAS_URL:-}"
[[ -z "$BAKED_BAAS_URL" || "$BAKED_BAAS_URL" =~ ^https?://[A-Za-z0-9.:/_-]+$ ]] ||
  { echo "OSIONOS_DESKTOP_BAAS_URL must be a plain http(s) URL, got: $BAKED_BAAS_URL" >&2; exit 2; }
printf '{"baasUrl":"%s","localStore":"%s"}\n' "$BAKED_BAAS_URL" "$LOCAL_STORE" >"$EL/desktop-config.json"
[ -z "$BAKED_BAAS_URL" ] || echo "  ▶ grobase: $BAKED_BAAS_URL · bridge: $API_URL"

# The files edition draws whiteboards itself and keeps them in the workspace folder
# (native/localBoards.mjs): it frames no whiteboard service, so the address is blank there.
WHITEBOARD_URL=https://localhost:3007
[ "$EDITION" != "files" ] || WHITEBOARD_URL=

echo "[1/4] Building standalone osionos frontend ($EDITION, base=./)…"
docker build -f infrastructure/docker/osionos/app.Dockerfile \
  --build-arg VITE_ALLOW_OFFLINE_MODE=false \
  --build-arg VITE_REQUIRE_BRIDGE_SESSION=false \
  --build-arg VITE_AUTH_MODE=portal \
  --build-arg VITE_BAAS_URL="$BAAS_URL" \
  --build-arg VITE_BAAS_API_KEY="$B_API_KEY" \
  --build-arg VITE_BAAS_KONG_KEY="$B_KONG_KEY" \
  --build-arg VITE_BAAS_EDGES_DB_ID="$B_EDGES_DB" \
  --build-arg VITE_BAAS_EDGES_TABLE="$B_EDGES_TBL" \
  --build-arg VITE_BAAS_GRAPH_RESOURCES="$B_RESOURCES" \
  --build-arg VITE_BAAS_GRAPH_GENERATORS="$B_GENERATORS" \
  --build-arg VITE_BAAS_NOTES_TABLE="$B_NOTES_TBL" \
  --build-arg VITE_BAAS_OVERLAY_TABLE="$B_OVERLAY_TBL" \
  --build-arg VITE_SECOND_BRAIN_V2="$B_SBV2" \
  --build-arg VITE_API_URL="$API_URL" \
  --build-arg VITE_MAIL_APP_URL=https://localhost:3002 \
  --build-arg VITE_CALENDAR_APP_URL=https://localhost:3003 \
  --build-arg VITE_WHITEBOARD_APP_URL="$WHITEBOARD_URL" \
  --build-arg VITE_APP_VERSION="desktop-$EDITION" \
  --build-arg VITE_BASE=./ \
  --build-arg GRAPH_RENDER_SHA="$(git ls-tree HEAD apps/graph_render | awk '{print $3}')" \
  -t "$FE_TAG" apps/osionos/app

echo "[2/4] Extracting dist -> $EL/renderer …"
cid="$(docker create "$FE_TAG")"
rm -rf "$EL/renderer" && mkdir -p "$EL/renderer"
docker cp "$cid:/usr/share/nginx/html/." "$EL/renderer/"
docker rm -f "$cid" >/dev/null

if [ "$EDITION" = "files" ]; then
  # The .omd codec is the app's own markdown engine, bundled from the pinned app source; its
  # two nested packages must be checked out (git submodule update --init in apps/osionos/app).
  # app://files answers with the Connector's fs modules, copied byte-identical (ADR 0098 LF10).
  echo "[2b/4] Bundling the .omd codec from the pinned app…"
  docker run --rm --user "$(id -u):$(id -g)" -e HOME=/tmp -e npm_config_cache=/tmp/.npm -e CODEC_DEPS=/tmp/codec-deps \
    -v "$REPO":/repo -w "/repo/$EL" public.ecr.aws/docker/library/node:22-bookworm-slim sh -ec "
      npm i --prefix /tmp/codec-deps --no-save --no-audit --no-fund esbuild@0.25.10 zod@4 >/dev/null
      node native/build-codec.mjs
      node native/build-hostfs.mjs"
  # app://files serves the app's own folder view (ADR 0098), built in its docker playground.
  echo "[2c/4] Building the folder view from the pinned app…"
  (cd apps/osionos/app && bash scripts/docker-run.sh build-editor)
  rm -rf "$EL/renderer/editor" && cp -R apps/osionos/app/build/editor "$EL/renderer/editor"
fi

# The smoke harness needs only the renderer; packaging is the slow, heavy part.
if [ "$RENDERER_ONLY" = 1 ]; then echo "Renderer ready in $EL/renderer (--renderer-only)."; exit 0; fi

# Attached databases (F14 D2): the Linux package carries the router; main.js finds it in resources.
rm -rf "$EL/router-runtime"
if [ "$EDITION" = "files" ] && [ "$PLATFORM" = "linux" ]; then
  echo "[2c/4] The data-plane router for attached databases…"
  # grobase main predates per-mount isolation in NANO_MOUNTS; build-router.sh refuses such a ref.
  GROBASE_REF="${GROBASE_REF:-origin/develop}" bash "$EL/build-router.sh" "$EL/router-runtime/data-plane-router"
  DIST_EXTRA="$DIST_EXTRA --config.extraResources.0.from=router-runtime --config.extraResources.0.to=router-runtime"
fi

echo "[3/4] Preparing icon…"
cp -f apps/osionos-desktop/src-tauri/icons/128x128@2x.png "$EL/icon.png" 2>/dev/null \
  || cp -f apps/osionos-desktop/src-tauri/icons/icon.png "$EL/icon.png" 2>/dev/null || true

echo "[4/4] Packaging with electron-builder ($PLATFORM, $BUILDER_IMG; first run pulls the image)…"
# Wine (Windows target) refuses a HOME it doesn't own — /tmp is root-owned — so give the
# builder a project-local, user-owned HOME for its wine prefix. Electron/npm caches stay in
# /tmp (sticky-writable, reused across builds, no re-download).
mkdir -p "$REPO/$EL/.builder-home"
docker run --rm --user "$(id -u):$(id -g)" \
  -e HOME=/project/.builder-home -e WINEPREFIX=/project/.builder-home/.wine \
  -e ELECTRON_CACHE=/tmp/.cache/electron -e ELECTRON_BUILDER_CACHE=/tmp/.cache/electron-builder \
  -e npm_config_cache=/tmp/.npm \
  -v "$REPO/$EL":/project -w /project \
  "$BUILDER_IMG" \
  sh -c "npm ci --no-audit --no-fund && npm run $DIST_SCRIPT $DIST_EXTRA"

echo
echo "Done ($EDITION/$PLATFORM). Artifacts in $EL/$OUT_DIR/ :"
ls -1 "$EL"/"$OUT_DIR"/*.deb "$EL"/"$OUT_DIR"/*.AppImage "$EL"/"$OUT_DIR"/*.exe 2>/dev/null || true
if [ "$EDITION" = "local" ]; then
  echo "Install the local edition with:  bash apps/osionos-electron/local-edition/install.sh"
else
  echo "Install with:  sudo bash apps/osionos-electron/install-app.sh"
fi
