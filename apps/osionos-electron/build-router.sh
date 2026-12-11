#!/usr/bin/env bash
# The data-plane router (grobase src/data-plane-router) as one static musl binary: the nano
# shape (in-process key store, no tenant-control) plus every engine adapter. The files edition
# ships it to dial the databases the owner attaches (F14 ruling D2).
#   bash apps/osionos-electron/build-router.sh <out-file>
# GROBASE_REF picks the source commit (default: the pinned grobase); the build is cached by the
# source tree's hash. ROUTER_BUILD_DIR holds the ~0.9 GB cargo target + registry.
# Caveat: builds the Linux x86_64 binary only. The release workflow compiles the same source with
# cargo on its macOS and Windows runners; a local macOS or Windows package built without one
# hides Settings → Databases (h6Attach false) rather than failing.
set -euo pipefail
OUT="${1:?usage: build-router.sh <out-file>}"
REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"; cd "$REPO"
CACHE=apps/osionos-electron/.native-cache; mkdir -p "$CACHE"
GROBASE_REF="${GROBASE_REF:-$(git -C apps/grobase rev-parse HEAD)}"
ROUTER_BUILD_DIR="${ROUTER_BUILD_DIR:-$REPO/$CACHE/router-build}"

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
mkdir -p "$(dirname "$OUT")"
cp "$CACHE/router-$ROUTER_TREE" "$OUT"; chmod 755 "$OUT"
