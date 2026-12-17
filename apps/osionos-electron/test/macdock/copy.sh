#!/bin/bash
# Runs ON THE MAC. Starts an isolated test copy with docking admitted (ASAP_MAC_DOCK=1), for the
# S10 measurement pass. mac-copy-isolated.sh passes no extra env, so this lets it unpack and start
# the copy, quits that first launch, and relaunches the same bundle with the same isolated
# HOME, data dir and port plus the admit variable. Never touches the installed app or its TCC record.
#   copy.sh start NAME ZIP PORT     prints "pid <mainPid>" once the debugging port answers
#   copy.sh stop NAME               delegates to mac-copy-isolated.sh (removes the copy)
# Caveat: "started" only means the debugging port answers within 40 s; the page's programs API is
# checked by the drivers (drive-lib.mjs), not here. The copy's Accessibility grant is the owner's
# step: a fresh copy is untrusted and every dock open answers not_trusted until granted.
set -euo pipefail
T=~/.asap-test
action="$1"; name="$2"
case "$name" in ''|new|*[!a-z0-9-]*) echo "refusing copy name: '$name'" >&2; exit 2 ;; esac
running() { pgrep -f "[.]asap-test/copy-$name/.*[.]app/Contents/MacOS/" || true; }
case "$action" in
  stop) exec "$T/mac-copy-isolated.sh" stop "$name" ;;
  start)
    zip="$3"; port="$4"
    "$T/mac-copy-isolated.sh" start "$name" "$zip" "$port"
    pids=$(running)
    if [ -n "$pids" ]; then echo "$pids" | xargs kill 2>/dev/null || true; fi
    for _ in $(seq 1 10); do [ -z "$(running)" ] && break; sleep 1; done
    [ -z "$(running)" ] || { echo "first launch of copy-$name did not quit" >&2; exit 1; }
    app=$(ls -d "$T/copy-$name"/*.app)
    home_dir="$T/home-copy-$name"
    open -g -n "$app" --env "CFFIXED_USER_HOME=$home_dir" --env "HOME=$home_dir" --env "ASAP_MAC_DOCK=1" \
      --args --remote-debugging-port="$port" --user-data-dir="$T/ud-copy-$name" --use-mock-keychain
    for _ in $(seq 1 40); do
      if curl -fsS "http://127.0.0.1:$port/json/version" >/dev/null 2>&1; then
        echo "pid $(running | head -n 1)"; exit 0
      fi
      sleep 1
    done
    echo "copy-$name never answered on $port after the admitted relaunch" >&2; exit 1 ;;
  *) echo "usage: copy.sh start NAME ZIP PORT | stop NAME" >&2; exit 2 ;;
esac
