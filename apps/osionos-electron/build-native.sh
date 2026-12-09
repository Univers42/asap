#!/usr/bin/env bash
# ===========================================================================
# osionos NATIVE edition (NO Docker at runtime) — assemble / test / package.
#
#   bash apps/osionos-electron/build-native.sh           # assemble native-runtime/ (with binaries)
#   bash apps/osionos-electron/build-native.sh --test     # + boot the whole stack end-to-end
#   bash apps/osionos-electron/build-native.sh --dist      # + build the frontend + electron-builder
#
# native-runtime/ = gateway (Node, from the prismatica image) + bridge (2 mjs) +
# native/ supervisor + models/*.sql + embedded postgres (zonky) + postgrest + the
# pure-JS `pg` client (zonky ships no psql/pg_isready, so firstrun/readiness use pg).
# Electron's own binary runs the Node children (ELECTRON_RUN_AS_NODE) — no node shipped.
# ===========================================================================
set -euo pipefail
REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"; cd "$REPO"
EL=apps/osionos-electron; RT="$EL/native-runtime"; CACHE="$EL/.native-cache"
GW_IMAGE="${AUTH_GATEWAY_IMAGE:-dlesieur/prismatica-auth-gateway:latest}"
GOTRUE_IMAGE="${BAAS_GOTRUE_IMAGE:-public.ecr.aws/supabase/gotrue:v2.188.1}"
PG_VER="${PG_VER:-16.4.0}"; PGRST_VER="${PGRST_VER:-v12.2.3}"; PGVECTOR_VER="${PGVECTOR_VER:-v0.8.0}"
MODE="${1:-}"

echo "[1/5] reset $RT"
rm -rf "$RT"; mkdir -p "$RT/gateway" "$RT/bridge" "$RT/native" "$RT/models" "$RT/pgsql" "$RT/bin"; mkdir -p "$CACHE"

# Sources come from git refs, never the working tree, so a dirty checkout cannot leak in.
# Default: the commits groot pins; OSIONOS_REF/PRISMATICA_REF=origin/develop|main for newer.
OSIONOS_REF="${OSIONOS_REF:-$(git -C apps/osionos/app rev-parse HEAD)}"
PRISMATICA_REF="${PRISMATICA_REF:-$(git -C apps/opposite-osiris rev-parse HEAD)}"
GROBASE_REF="${GROBASE_REF:-$(git -C apps/grobase rev-parse HEAD)}"
# The router's cargo target + registry are ~0.9 GB: ROUTER_BUILD_DIR puts them on a bigger disk.
ROUTER_BUILD_DIR="${ROUTER_BUILD_DIR:-$REPO/$CACHE/router-build}"

echo "[2/5] auth-gateway: scripts + mail templates from prismatica $PRISMATICA_REF, @grobase/js from $GW_IMAGE"
git -C apps/opposite-osiris archive "$PRISMATICA_REF" scripts src/email-templates | tar -x -C "$RT/gateway"
cid="$(docker create "$GW_IMAGE")"
mkdir -p "$RT/gateway/node_modules/@grobase"
docker cp "$cid:/app/node_modules/@grobase/js" "$RT/gateway/node_modules/@grobase/js" >/dev/null
docker rm -f "$cid" >/dev/null

echo "[3/5] bridge from osionos $OSIONOS_REF + native modules + migrations"
# Same set as the bridge image (apps/osionos/app/docker/services/bridge/Dockerfile COPY lines).
BRIDGE_SRC="$(mktemp -d)"; trap 'rm -rf "$BRIDGE_SRC"' EXIT
git -C apps/osionos/app archive "$OSIONOS_REF" scripts | tar -x -C "$BRIDGE_SRC"
find "$BRIDGE_SRC/scripts" -maxdepth 1 \( -name 'bridge-*.mjs' -o -name 'ide-*.mjs' \) \
  ! -name '*.test.mjs' -exec cp {} "$RT/bridge/" \;
cp -r "$BRIDGE_SRC/scripts/moderation-lists" "$RT/bridge/"
# The supervisor sets these, and a source that predates them ignores them silently: refuse it.
grep -q "strictOriginRefusal" "$RT/bridge/bridge-cors-origin.mjs" 2>/dev/null \
  || { echo "osionos $OSIONOS_REF predates OSIONOS_BRIDGE_STRICT_ORIGIN (osionos ce15492ca); set OSIONOS_REF=origin/develop" >&2; exit 1; }
grep -q "AUTH_GATEWAY_HOST" "$RT/gateway/scripts/auth-gateway.mjs" \
  || { echo "prismatica $PRISMATICA_REF predates AUTH_GATEWAY_HOST (prismatica bbb1d56); set PRISMATICA_REF=origin/main" >&2; exit 1; }
cp "$EL"/native/firstrun.mjs "$EL"/native/restProxy.mjs "$EL"/native/supervisor.mjs "$EL"/native/dataFacade.mjs \
   "$EL"/native/supervisor-run.mjs "$EL"/native/backup.mjs "$EL"/native/bootstrap.sql "$RT/native/"
cp models/*.sql "$RT/models/"
# The schema hosted runs: every grobase migration in pg-migrate's glob order, then the groot
# models in the shared order (scripts/apply-models.sh).
GB_MIGRATIONS=apps/grobase/scripts/migrations/postgresql
for f in "$GB_MIGRATIONS"/*.sql; do cp "$f" "$RT/models/grobase-${f##*/}"; done
{ (cd "$RT/models" && find . -maxdepth 1 -name 'grobase-*.sql' -printf '%f\n' | LC_ALL=C sort)
  bash scripts/apply-models.sh order | sed 's|.*/||'; } > "$RT/models/ORDER"

echo "[4/5] acquire binaries (cached in $CACHE): embedded postgres $PG_VER + postgrest $PGRST_VER"
if [ ! -f "$CACHE/pg-$PG_VER.txz" ]; then

  curl -fsSL --proto '=https' --tlsv1.2 -o "$CACHE/pg.jar" "https://repo1.maven.org/maven2/io/zonky/test/postgres/embedded-postgres-binaries-linux-amd64/${PG_VER}/embedded-postgres-binaries-linux-amd64-${PG_VER}.jar"

  rm -rf "$CACHE/pgx"; mkdir -p "$CACHE/pgx"; ( cd "$CACHE/pgx" && unzip -oq "../pg.jar" )
  mv "$CACHE/pgx"/postgres-linux-*.txz "$CACHE/pg-$PG_VER.txz"; rm -rf "$CACHE/pgx" "$CACHE/pg.jar"
fi
tar -xJf "$CACHE/pg-$PG_VER.txz" -C "$RT/pgsql"
# pgvector (the AI, social and recommendation models) is not in zonky's contrib set.
if [ ! -f "$CACHE/pgvector-$PGVECTOR_VER/vector.so" ]; then
  mkdir -p "$CACHE/pgvector-$PGVECTOR_VER"
  docker run --rm -v "$REPO/$CACHE/pgvector-$PGVECTOR_VER":/out public.ecr.aws/docker/library/postgres:16-bookworm bash -ec "
    apt-get update -qq && apt-get install -y -qq --no-install-recommends build-essential git ca-certificates postgresql-server-dev-16 >/dev/null
    git clone -q --depth 1 --branch $PGVECTOR_VER https://github.com/pgvector/pgvector.git /src && cd /src && make -s OPTFLAGS='' >/dev/null
    cp vector.so vector.control sql/vector--*.sql /out/ && chown -R $(id -u):$(id -g) /out"
fi
# pg_dump/pg_restore for logical backups (ADR 0091 L10): zonky ships only the server. Built on
# bullseye (glibc 2.31) without OpenSSL (socket only), libpq beside them via an $ORIGIN run-path.
if [ ! -x "$CACHE/pgclient-$PG_VER/bin/pg_dump" ]; then
  mkdir -p "$CACHE/pgclient-$PG_VER"
  docker run --rm -v "$REPO/$CACHE/pgclient-$PG_VER":/out public.ecr.aws/docker/library/debian:bullseye-slim bash -ec "
    printf 'deb http://archive.debian.org/debian bullseye main\ndeb http://archive.debian.org/debian-security bullseye-security main\n' > /etc/apt/sources.list
    apt-get update -qq && apt-get install -y -qq --no-install-recommends build-essential curl ca-certificates zlib1g-dev bison flex patchelf >/dev/null
    curl -fsSL --proto '=https' https://ftp.postgresql.org/pub/source/v${PG_VER%.0}/postgresql-${PG_VER%.0}.tar.bz2 | tar -xj -C /tmp
    cd /tmp/postgresql-${PG_VER%.0} && ./configure -q --prefix=/opt/pg --without-readline --without-icu --without-openssl --with-zlib >/dev/null
    make -s -C src/interfaces/libpq install >/dev/null && make -s -C src/bin/pg_dump install >/dev/null
    mkdir -p /out/bin /out/lib && cp /opt/pg/bin/pg_dump /opt/pg/bin/pg_restore /out/bin/ && cp -P /opt/pg/lib/libpq.so* /out/lib/
    for b in /out/bin/pg_dump /out/bin/pg_restore; do patchelf --set-rpath '\$ORIGIN/../lib' \$b; done
    chown -R $(id -u):$(id -g) /out"
fi
cp -r "$CACHE/pgclient-$PG_VER" "$RT/pgclient"
cp "$CACHE/pgvector-$PGVECTOR_VER/vector.so" "$RT/pgsql/lib/postgresql/"
cp "$CACHE/pgvector-$PGVECTOR_VER"/vector.control "$CACHE/pgvector-$PGVECTOR_VER"/vector--*.sql "$RT/pgsql/share/postgresql/extension/"
if [ ! -f "$CACHE/postgrest-$PGRST_VER" ]; then

  curl -fsSL --proto '=https' --tlsv1.2 -o "$CACHE/pgrst.tar.xz" "https://github.com/PostgREST/postgrest/releases/download/${PGRST_VER}/postgrest-${PGRST_VER}-linux-static-x64.tar.xz"

  tar -xJf "$CACHE/pgrst.tar.xz" -C "$CACHE"; mv "$CACHE/postgrest" "$CACHE/postgrest-$PGRST_VER"; rm -f "$CACHE/pgrst.tar.xz"
fi
cp "$CACHE/postgrest-$PGRST_VER" "$RT/bin/postgrest"; chmod +x "$RT/bin/postgrest"
echo "  + gotrue (static Go binary) + its 69 migrations from $GOTRUE_IMAGE"
gid="$(docker create "$GOTRUE_IMAGE")"
docker cp "$gid:/usr/local/bin/auth" "$RT/bin/gotrue" >/dev/null; chmod +x "$RT/bin/gotrue"
mkdir -p "$RT/gotrue-migrations"; docker cp "$gid:/usr/local/etc/auth/migrations/." "$RT/gotrue-migrations/" >/dev/null
docker rm -f "$gid" >/dev/null

# The data-plane router, static musl, in its single-binary nano shape plus every engine
# adapter (ADR 0091 L17): no tenant-control behind it. Keyed by the source tree's hash.
ROUTER_TREE="$(git -C apps/grobase rev-parse "$GROBASE_REF:src/data-plane-router")"
git -C apps/grobase grep -q "isolation: s.isolation" "$GROBASE_REF" -- src/data-plane-router/crates/data-plane-server/src/nano.rs \
  || { echo "FAIL grobase $GROBASE_REF predates per-mount isolation in NANO_MOUNTS: set GROBASE_REF=origin/develop"; exit 1; }
echo "  + data-plane router (nano,engines-full, musl) from grobase $GROBASE_REF"
if [ ! -x "$CACHE/router-$ROUTER_TREE" ]; then
  src="$ROUTER_BUILD_DIR/src-$ROUTER_TREE"; rm -rf "$src"; mkdir -p "$src" "$ROUTER_BUILD_DIR/target" "$ROUTER_BUILD_DIR/cargo"
  git -C apps/grobase archive "$GROBASE_REF" src/data-plane-router | tar -x -C "$src"
  docker run --rm -e CARGO_HOME=/cargo -e CARGO_TARGET_DIR=/target -e CARGO_BUILD_TARGET=x86_64-unknown-linux-musl \
    -e CARGO_TARGET_X86_64_UNKNOWN_LINUX_MUSL_RUSTFLAGS="-C target-feature=+crt-static" \
    -v "$src/src/data-plane-router":/src:ro -v "$ROUTER_BUILD_DIR/target":/target -v "$ROUTER_BUILD_DIR/cargo":/cargo \
    -w /src mirror.gcr.io/library/rust:1.96-alpine sh -ec "
      apk add --no-cache musl-dev gcc make perl >/dev/null
      cargo build --locked --profile nano -p data-plane-server --bin data-plane-router --no-default-features --features nano,engines-full
      chown -R $(id -u):$(id -g) /target /cargo"
  cp "$ROUTER_BUILD_DIR/target/x86_64-unknown-linux-musl/nano/data-plane-router" "$CACHE/router-$ROUTER_TREE"
  rm -rf "$src"
fi
cp "$CACHE/router-$ROUTER_TREE" "$RT/bin/data-plane-router"; chmod +x "$RT/bin/data-plane-router"

echo "[5/5] bundle the pure-JS pg client (zonky ships no psql)"
docker run --rm --user "$(id -u):$(id -g)" -e HOME=/tmp -e npm_config_cache=/tmp/.npm \
  -v "$REPO/$RT":/w -w /w public.ecr.aws/docker/library/node:22-bookworm-slim \
  npm install pg@8 --no-audit --no-fund --omit=dev >/dev/null 2>&1
echo "  assembled $(find "$RT" -type f | wc -l) files ($(du -sh "$RT" | cut -f1)); pg=$(find "$RT"/pgsql/bin -mindepth 1 -maxdepth 1 -printf '%f ')"

# ---- --test: boot the whole stack end-to-end in one container --------------
if [ "$MODE" = "--test" ]; then
  echo "==> building the integration test image (node22 + libs; binaries come from the bundle)…"
  docker build -t osio-native-test - < "$EL/Dockerfile.native-test"
  echo "==> booting the native stack end-to-end (no docker-compose, real bundled binaries)…"
  docker rm -f osio-native-run >/dev/null 2>&1 || true
  docker run --rm --name osio-native-run -v "$REPO/$RT":/rt:ro osio-native-test
  exit 0
fi

# ---- --dist: frontend + electron-builder -----------------------------------
if [ "$MODE" = "--dist" ]; then
  echo "==> [fe] building the native frontend (talks to the bridge on 127.0.0.1:4000)…"
  docker build -f infrastructure/docker/osionos/app.Dockerfile \
    --build-arg VITE_ALLOW_OFFLINE_MODE=false --build-arg VITE_REQUIRE_BRIDGE_SESSION=false \
    --build-arg VITE_AUTH_MODE=portal --build-arg VITE_BAAS_URL="" \
    --build-arg VITE_API_URL="http://127.0.0.1:4000" --build-arg VITE_APP_VERSION="desktop-native" \
    --build-arg VITE_BASE=./ --build-arg GRAPH_RENDER_SHA="$(git ls-tree HEAD apps/graph_render | awk '{print $3}')" \
    -t osionos-electron-frontend:native apps/osionos/app
  cid2="$(docker create osionos-electron-frontend:native)"; rm -rf "$EL/renderer"; mkdir -p "$EL/renderer"
  docker cp "$cid2:/usr/share/nginx/html/." "$EL/renderer/"; docker rm -f "$cid2" >/dev/null
  cp -f apps/osionos-desktop/src-tauri/icons/128x128@2x.png "$EL/icon.png" 2>/dev/null || true

  echo "==> [pkg] electron-builder (native config, extraResources=native-runtime)…"
  VER="$(sed -n 's/.*"version": *"\([^"]*\)".*/\1/p' "$EL/package.json" | head -1)"
  mkdir -p "$EL/.builder-home"
  docker run --rm --user "$(id -u):$(id -g)" \
    -e HOME=/project/.builder-home -e ELECTRON_CACHE=/tmp/.cache/electron -e ELECTRON_BUILDER_CACHE=/tmp/.cache/electron-builder -e npm_config_cache=/tmp/.npm \
    -v "$REPO/$EL":/project -w /project electronuserland/builder:latest \
    sh -c "npm ci --no-audit --no-fund && npm run dist:native -- --config.extraMetadata.version=${VER}-native"
  echo "Done. Native artifacts in $EL/dist-native/ :"
  ls -1 "$EL"/dist-native/*.deb "$EL"/dist-native/*.AppImage 2>/dev/null || true
  exit 0
fi

echo "done (assembly only). Re-run with --test (boot e2e) or --dist (build the app)."
