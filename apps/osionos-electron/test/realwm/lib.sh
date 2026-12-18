#!/usr/bin/env bash
# Shared plumbing of the real-WM rig: a private X server (display >= 300), a real window manager on
# it, a private session bus, a throwaway HOME, and the harness driven over a fifo. Sourced by run.sh.
# Caveat: every wait below is a bounded poll (0.1 s steps); a machine slower than the bound reads as
# a FAIL line with the observed values, never as a hang. Settle sleeps after clicks are guesses at
# the WM's latency and can turn a slow-but-correct run into a FAIL.

DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
APP_DIR="$(cd "$DIR/../.." && pwd)"
export TMPDIR="${TMPDIR:-/tmp}"
RESULTS_ROOT="${REALWM_RESULTS:-$TMPDIR/realwm-results}"
TYPED50="abcdefghijklmnopqrstuvwxyzabcdefghijklmnopqrstuvwx"

# <colon list> without the entries under the owner's HOME.
without_home() {
  local d kept=() IFS=:
  for d in $1; do [[ "$d" == "$HOME"/* ]] || kept+=("$d"); done
  echo "${kept[*]}"
}

# The rig never shares the owner's bus, HOME or config: it re-executes itself under its own
# dbus-run-session with XDG dirs in a throwaway HOME, removed on exit. A Plasma login lists the
# owner's ~/.config/kdedefaults (kwinrc, kdeglobals) in XDG_CONFIG_DIRS and the owner's flatpak
# exports in XDG_DATA_DIRS; those entries and the owner's gtkrc are dropped, so kwin and konsole
# in the rig start from the system defaults.
isolate() {
  [ -n "${REALWM_IN_DBUS:-}" ] && return 0
  export REALWM_IN_DBUS=1 REALWM_RUN_ID="realwm-$$-$RANDOM"
  unset WAYLAND_DISPLAY ELECTRON_RUN_AS_NODE DBUS_SESSION_BUS_ADDRESS GTK_RC_FILES GTK2_RC_FILES
  XDG_CONFIG_DIRS="$(without_home "${XDG_CONFIG_DIRS:-/etc/xdg}")"
  XDG_DATA_DIRS="$(without_home "${XDG_DATA_DIRS:-/usr/local/share:/usr/share}")"
  export XDG_CONFIG_DIRS XDG_DATA_DIRS
  export XDG_SESSION_TYPE=x11
  REALWM_HOME="$TMPDIR/realwm-home-$$"
  mkdir -p "$REALWM_HOME/.config" "$REALWM_HOME/.local/share" "$REALWM_HOME/.local/state" "$REALWM_HOME/.cache" "$REALWM_HOME/runtime"
  chmod 700 "$REALWM_HOME/runtime"
  export REALWM_HOME HOME="$REALWM_HOME"
  export XDG_CONFIG_HOME="$REALWM_HOME/.config" XDG_DATA_HOME="$REALWM_HOME/.local/share"
  export XDG_STATE_HOME="$REALWM_HOME/.local/state" XDG_CACHE_HOME="$REALWM_HOME/.cache"
  export XDG_RUNTIME_DIR="$REALWM_HOME/runtime"
  exec dbus-run-session -- bash "$0" "$@"
}

electron_bin() {
  if [ -n "${ELECTRON_BIN:-}" ]; then echo "$ELECTRON_BIN"; return; fi
  (cd "$APP_DIR" && node -p 'require("electron")')
}

PIDS=()
RUN_TMP="$TMPDIR/realwm-run-$$"

# Every process the rig started carries REALWM_RUN_ID in its environment, including the ones the
# harness launched detached, so they are found by pid without touching anything else on the machine.
sweep_run() {
  local p
  for p in /proc/[0-9]*; do
    p="${p#/proc/}"
    [ "$p" = "$$" ] || [ "$p" = "$PPID" ] && continue
    grep -qzx "REALWM_RUN_ID=$REALWM_RUN_ID" "/proc/$p/environ" 2>/dev/null && kill -9 "$p" 2>/dev/null
  done
  return 0
}

cleanup() {
  exec 3>&- 2>/dev/null
  local p
  for p in "${PIDS[@]}"; do kill "$p" 2>/dev/null; done
  sleep 0.3
  sweep_run
  # Electron's dialogs start the private bus's document portal, which mounts runtime/doc; sweep_run
  # kills it without an unmount, and the stale mount kept the throwaway HOME from being removed.
  [ -n "${REALWM_HOME:-}" ] && fusermount3 -u -z "$REALWM_HOME/runtime/doc" 2>/dev/null
  rm -rf "$RUN_TMP" "${REALWM_HOME:-}"
}

pick_display() {
  local d
  for d in $(seq 300 399); do
    if [ ! -e "/tmp/.X11-unix/X$d" ] && [ ! -e "/tmp/.X$d-lock" ]; then echo "$d"; return 0; fi
  done
  return 1
}

# Two rigs can pick the same free number; the lock file names the server that won.
start_x() {
  local d xpid _try
  for _try in 1 2 3 4 5; do
    d="$(pick_display)" || { echo "no free X display in 300-399" >&2; return 1; }
    Xvfb ":$d" -screen 0 1400x900x24 -nolisten tcp -noreset >/dev/null 2>&1 &
    xpid=$!
    for _ in $(seq 50); do [ -S "/tmp/.X11-unix/X$d" ] && break; sleep 0.1; done
    if kill -0 "$xpid" 2>/dev/null && [ "$(tr -d ' \n' <"/tmp/.X$d-lock" 2>/dev/null)" = "$xpid" ]; then
      PIDS+=("$xpid"); export DISPLAY=":$d"; return 0
    fi
    kill "$xpid" 2>/dev/null
  done
  return 1
}

wm_name() {
  local id
  id="$(xprop -root _NET_SUPPORTING_WM_CHECK 2>/dev/null | grep -o '0x[0-9a-fA-F]*' | head -1)"
  [ -n "$id" ] && xprop -id "$id" _NET_WM_NAME 2>/dev/null | sed -n 's/.*= "\(.*\)"/\1/p'
}

start_wm() {
  local wm="$1"
  start_x || return 1
  case "$wm" in
    kwin) KWIN_COMPOSE=N kwin_x11 --replace >"$RUN_TMP/wm.log" 2>&1 & PIDS+=($!) ;;
    xfwm4) xfwm4 --replace --compositor=off >"$RUN_TMP/wm.log" 2>&1 & PIDS+=($!) ;;
    none) return 0 ;;
    *) echo "unknown WM: $wm" >&2; return 1 ;;
  esac
  for _ in $(seq 100); do [ -n "$(wm_name)" ] && break; sleep 0.1; done
  sleep 0.5
  [ -n "$(wm_name)" ] || { echo "WM $wm did not set _NET_SUPPORTING_WM_CHECK" >&2; return 1; }
}

record_wm() {
  local wm="$1" version policy
  case "$wm" in
    kwin) version="$(kwin_x11 --version 2>/dev/null | head -1)"; policy="ClickToFocus (KWin default: no kwinrc in the throwaway HOME)"; ;;
    xfwm4) version="$(xfwm4 --version 2>/dev/null | head -1)"; policy="click_to_focus=true (xfwm4 default: no xfconf in the throwaway HOME)"; ;;
    *) version="none"; policy="none" ;;
  esac
  {
    echo "wm=$wm name=$(wm_name) version=$version"
    echo "focus_policy=$policy"
    echo "compositor=off display=$DISPLAY screen=$(xdpyinfo 2>/dev/null | awk '/dimensions:/ {print $2}')"
    echo "electron=$(cd "$APP_DIR" && node -p 'require("electron/package.json").version') date=$(date -u +%FT%TZ)"
    # PP16: a green record counts only for the commit it names; dirty=1 means it names none.
    echo "commit=$(git -C "$APP_DIR" rev-parse HEAD) dirty=$(git -C "$APP_DIR" status --porcelain --untracked-files=no -- . | grep -q . && echo 1 || echo 0)"
  } >"$OUT_DIR/wm.txt"
}

wait_log() {
  local pat="$1" tries="${2:-100}"
  for _ in $(seq "$tries"); do
    grep -q "$pat" "$RUN_TMP/harness.log" 2>/dev/null && return 0
    sleep 0.1
  done
  return 1
}

# start_harness <command json> <window class> [panes|views]; HARNESS_TERMINAL=1 makes the entry a
# Terminal=true one (LP7).
start_harness() {
  rm -f "$RUN_TMP/in.fifo"
  mkfifo "$RUN_TMP/in.fifo"
  : >"$RUN_TMP/harness.log"
  HARNESS_CMD="$1" HARNESS_CLASS="$2" HARNESS_WIRING="${3:-panes}" HARNESS_TERMINAL="${HARNESS_TERMINAL:-0}" "$ELECTRON" --no-sandbox --ozone-platform=x11 "$DIR/harness/main.js" \
    <"$RUN_TMP/in.fifo" >"$RUN_TMP/harness.log" 2>"$RUN_TMP/harness.err" &
  HARNESS_PID=$!
  PIDS+=("$HARNESS_PID")
  exec 3>"$RUN_TMP/in.fifo"
  if ! wait_log '"ev":"ready"' 150; then
    echo "harness not ready:" >&2; tail -5 "$RUN_TMP/harness.err" >&2
    return 1
  fi
  HOST="$(grep -o '"host":[0-9]*' "$RUN_TMP/harness.log" | head -1 | cut -d: -f2)"
}

send() { printf '%s\n' "$1" >&3; }

stop_harness() {
  kill -0 "${HARNESS_PID:-0}" 2>/dev/null && send quit 2>/dev/null
  exec 3>&- 2>/dev/null
  for _ in $(seq 30); do kill -0 "$HARNESS_PID" 2>/dev/null || break; sleep 0.1; done
  kill "$HARNESS_PID" 2>/dev/null
  wait "$HARNESS_PID" 2>/dev/null
  return 0
}

open_and_place() {
  local before
  before="$(grep -c '"ev":"ids"' "$RUN_TMP/harness.log")"
  send open
  for _ in $(seq 150); do
    [ "$(grep -c '"ev":"ids"' "$RUN_TMP/harness.log")" -gt "$before" ] && break
    grep -q '"ev":"open_failed"' "$RUN_TMP/harness.log" && return 1
    sleep 0.1
  done
  BOX="$(grep -o '"box":[0-9]*' "$RUN_TMP/harness.log" | tail -1 | cut -d: -f2)"
  PROG="$(grep -o '"window":[0-9]*' "$RUN_TMP/harness.log" | tail -1 | cut -d: -f2)"
  [ "${BOX:-0}" -gt 0 ] || return 1
  send place
  wait_log '"ev":"placed"' 50 || return 1
  sleep 0.2
}

harness_open() { start_harness "$@" && open_and_place; }

keylog_cmd() { echo "[\"bash\",\"-c\",\"exec node $DIR/keylog.mjs ${2:-} > $1\"]"; }

host_origin() {
  xwininfo -id "$HOST" | awk '/Absolute upper-left X:/ {x=$4} /Absolute upper-left Y:/ {y=$4} END {print x, y}'
}

click_at() {
  local ox oy
  read -r ox oy <<<"$(host_origin)"
  xdotool mousemove "$((ox + $1))" "$((oy + $2))" click 1
  sleep 0.1
}
click_pane() { click_at 400 280; }
click_field() { click_at 200 32; }

key_count() { if [ -s "$1" ]; then tail -n 1 "$1"; else echo 0; fi; }

field_len() {
  local v
  v="$(grep '"ev":"field"' "$RUN_TMP/harness.log" | tail -1 | sed -n 's/.*"value":"\([^"]*\)".*/\1/p')"
  echo "${#v}"
}

hex_to_dec() { if [ -n "$1" ]; then echo $(($1)); else echo 0; fi; }
# xfwm4 writes _NET_ACTIVE_WINDOW as two ids (the window, then 0x0); the first is the active one.
active_win() { hex_to_dec "$(xprop -root _NET_ACTIVE_WINDOW 2>/dev/null | grep -o '0x[0-9a-fA-F]*' | head -1)"; }
focus_win() { xdotool getwindowfocus 2>/dev/null || echo 0; }
# One step of the WM's own window switcher, the code alt-tab runs.
# Caveat: on kwin_x11 the rig's synthetic alt+Tab never reaches kglobalaccel's grab (control with
# two plain windows: the active id did not move in 3/3 presses), so the switcher's own action is
# invoked over the rig's private bus instead; the key grab itself is not exercised there.
switch_window() {
  case "$WM" in
    kwin) qdbus org.kde.kglobalaccel /component/kwin org.kde.kglobalaccel.Component.invokeShortcut "Walk Through Windows" >/dev/null 2>&1 ;;
    *) xdotool keydown alt; sleep 0.05; xdotool key Tab; sleep 0.1; xdotool keyup alt ;;
  esac
}
root_id() { hex_to_dec "$(xwininfo -root | awk '/Window id:/ {print $4}')"; }

# Position in the WM's bottom-to-top stacking list; 0 when the WM does not list the window.
stacking_pos() {
  local idx=0 w
  for w in $(xprop -root _NET_CLIENT_LIST_STACKING 2>/dev/null | grep -o '0x[0-9a-fA-F]*'); do
    idx=$((idx + 1))
    [ "$((w))" -eq "$1" ] && { echo "$idx"; return 0; }
  done
  echo 0
}

is_viewable() { xwininfo -id "$1" 2>/dev/null | grep -q 'Map State: IsViewable'; }
parent_id() { hex_to_dec "$(xwininfo -children -id "$1" 2>/dev/null | sed -n 's/.*Parent window id: \(0x[0-9a-fA-F]*\).*/\1/p')"; }
pid_of() { xprop -id "$1" _NET_WM_PID 2>/dev/null | grep -o '[0-9]*$' || echo 0; }
# kate answers SIGTERM on an unsaved document with a save prompt and stays: pp2 left one per
# passing run, and from the 7th to 9th run on one of those prompts took the next run's typing (kwin,
# 3 batches of 15; after this, 15/15). So a program the rig typed into ends with SIGKILL. Never pid 0 or empty:
# kill 0 signals the rig's own process group.
end_unsaved() { [ "${1:-0}" -gt 0 ] 2>/dev/null && kill -9 "$1" 2>/dev/null; return 0; }
containers() { xdotool search --classname '^asap-program$' 2>/dev/null | wc -l; }
root_children() { xwininfo -root -children 2>/dev/null | awk '/child(ren)?[:.]/ {print $1; exit}'; }
shot() { import -window root "$OUT_DIR/$1" 2>/dev/null; }

# verdict <out> <label> <condition 0|1> <details>
verdict() {
  if [ "$3" -eq 1 ]; then echo "$2 PASS $4" >>"$1"; else echo "$2 FAIL $4" >>"$1"; fi
}
