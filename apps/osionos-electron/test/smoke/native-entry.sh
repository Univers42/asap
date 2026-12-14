#!/usr/bin/env bash
# Runs INSIDE the smoke container: start the app under Xvfb with a debugging port, drive it.
# SMOKE_SCRIPT picks the driver; SMOKE_PROFILE (JSON) presets userData/profiles.json and
# SMOKE_SERVE_PORT serves a stand-in remote server on loopback for the profile smoke.
set -euo pipefail
cd /app
export HOME=/tmp/home && mkdir -p "$HOME/.config/osionos"
if [ -n "${SMOKE_PROFILE:-}" ]; then printf '%s' "$SMOKE_PROFILE" >"$HOME/.config/osionos/profiles.json"; fi
# SMOKE_ROWS: a workspace holding that many row pages, written before the app opens it (RW8).
if [ -n "${SMOKE_ROWS:-}" ]; then
  rows="$HOME/Documents/ASAP/Rows" && mkdir -p "$rows" "$HOME/.config/osionos/files-edition"
  node /app/test/bench/rows-bench.mjs --write "$rows" "$SMOKE_ROWS"
  printf '{"ownerId":"00000000-0000-4000-8000-0000000000aa","ownerName":"Owner","workspaces":[{"id":"00000000-0000-4000-8000-0000000000bb","name":"Rows","slug":"rows","dir":"%s","createdAt":"2026-12-09T00:00:00.000Z"}]}\n' "$rows" >"$HOME/.config/osionos/files-edition/workspaces.json"
  sleep 2.1 # past the store's racy window
fi
# SMOKE_DISK: a "This computer" folder granted before the app opens, for the files smoke's writes.
if [ -n "${SMOKE_DISK:-}" ]; then node /smoke/files-disk-fixture.mjs; fi
if [ -n "${SMOKE_SERVE_PORT:-}" ]; then node /smoke/native-profile-server.mjs "$SMOKE_SERVE_PORT" & fi
# A fixed display and auth file, so the driver can press keys (xdotool) on the app's screen.
export XAUTHORITY=/tmp/smoke.xauth && mkdir -p /tmp/fb
xvfb-run -n 99 -f "$XAUTHORITY" -s "-screen 0 1440x900x24 -fbdir /tmp/fb" ./node_modules/electron/dist/electron . --no-sandbox --remote-debugging-port=9222 >"$SMOKE_OUT/electron.log" 2>&1 &
DISPLAY=:99 node "/smoke/${SMOKE_SCRIPT:-files-smoke.mjs}"
