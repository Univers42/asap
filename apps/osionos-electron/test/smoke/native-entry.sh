#!/usr/bin/env bash
# Runs INSIDE the smoke container: start the app under Xvfb with a debugging port, drive it.
# SMOKE_SCRIPT picks the driver; SMOKE_PROFILE (JSON) presets userData/profiles.json and
# SMOKE_SERVE_PORT serves a stand-in remote server on loopback for the profile smoke.
set -euo pipefail
cd /app
export HOME=/tmp/home && mkdir -p "$HOME/.config/osionos"
if [ -n "${SMOKE_PROFILE:-}" ]; then printf '%s' "$SMOKE_PROFILE" >"$HOME/.config/osionos/profiles.json"; fi
if [ -n "${SMOKE_SERVE_PORT:-}" ]; then node /smoke/native-profile-server.mjs "$SMOKE_SERVE_PORT" & fi
# A fixed display and auth file, so the driver can press keys (xdotool) on the app's screen.
export XAUTHORITY=/tmp/smoke.xauth
xvfb-run -n 99 -f "$XAUTHORITY" -s "-screen 0 1440x900x24" ./node_modules/electron/dist/electron . --no-sandbox --remote-debugging-port=9222 >"$SMOKE_OUT/electron.log" 2>&1 &
DISPLAY=:99 node "/smoke/${SMOKE_SCRIPT:-files-smoke.mjs}"
