#!/usr/bin/env bash
# Runs INSIDE the native smoke container: put native-runtime/ where an unpacked Electron looks
# for it (process.resourcesPath), start the app under Xvfb with a debugging port, drive it.
set -euo pipefail
cd /app
ln -sfn /app/native-runtime /app/node_modules/electron/dist/resources/native-runtime
export HOME=/tmp/home && mkdir -p "$HOME"
xvfb-run -a -s "-screen 0 1440x900x24" ./node_modules/electron/dist/electron . --no-sandbox --remote-debugging-port=9222 >"$SMOKE_OUT/electron.log" 2>&1 &
node /smoke/native-smoke.mjs
