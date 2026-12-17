#!/usr/bin/env bash
# PP13, PP3, PP14 and PP12: where the container ends after the host moves, and what is left after
# the host dies, reloads, closes or quits. Sourced by run.sh after lib.sh, cases-keys.sh and
# cases-desktop.sh; each case appends PASS|FAIL lines to <out>.
# Caveat: Xvfb has one screen and one DPI. "Two monitors" here are xrandr --setmonitor halves of
# that screen, so a mixed-DPI move is NOT shown; the line says so instead of passing.

# One xwininfo read: "x y width height" of the container on the root.
box_rect() {
  xwininfo -id "$BOX" 2>/dev/null | awk '/Absolute upper-left X:/ {x=$4} /Absolute upper-left Y:/ {y=$4} /Width:/ {w=$2} /Height:/ {h=$2} END {print x, y, w, h}'
}
hidden_count() { grep -c '"state":"hidden"' "$RUN_TMP/harness.log"; }

# PP13: 100 ms after the change the container is over the pane slot (page 100,88, 600x400), or it
# is unmapped and main has said "hidden" since the change began.
check_pane_rect() {
  local label="$1" out="$2" hidden_before="$3" hx hy bx by bw bh
  sleep 0.1
  read -r hx hy <<<"$(host_origin)"
  read -r bx by bw bh <<<"$(box_rect)"
  if ! is_viewable "$BOX"; then
    verdict "$out" "$label" "$([ "$(hidden_count)" -gt "$hidden_before" ] && echo 1 || echo 0)" "unmapped hidden_states=$(($(hidden_count) - hidden_before))"
    return
  fi
  verdict "$out" "$label" "$([ "$bx" -eq $((hx + 100)) ] && [ "$by" -eq $((hy + 88)) ] && [ "$bw" -eq 600 ] && [ "$bh" -eq 400 ] && echo 1 || echo 0)" \
    "got=$bx,$by,${bw}x$bh want=$((hx + 100)),$((hy + 88)),600x400"
}

pp13_state() {
  local label="$1" out="$2" add="$3" hb
  hb="$(hidden_count)"
  wmctrl -i -r "$HOST" -b "add,$add"; check_pane_rect "$label" "$out" "$hb"
  [ "$label" = "fullscreen run=1" ] && shot "pp13-fullscreen-1.png"
  wmctrl -i -r "$HOST" -b "remove,$add"; sleep 0.25
}

# PP13: another virtual desktop is passed when the container went along with the host.
pp13_desktop() {
  local label="$1" out="$2" hd bd hb
  hb="$(hidden_count)"
  wmctrl -n 2; wmctrl -i -r "$HOST" -t 1; wmctrl -s 1
  check_pane_rect "$label" "$out" "$hb"
  hd="$(xprop -id "$HOST" _NET_WM_DESKTOP 2>/dev/null | grep -o '[0-9]*$')"
  bd="$(xprop -id "$BOX" _NET_WM_DESKTOP 2>/dev/null | grep -o '[0-9]*$')"
  echo "$label desktops host=${hd:-none} box=${bd:-none}" >>"$out"
  wmctrl -i -r "$HOST" -t 0; wmctrl -s 0; sleep 0.25
}

# PP13: the trail is the time from the host's ConfigureNotify to the container's, per move, read
# from log line <from> on.
# Caveat: a host configure with no container configure after it (a move main skipped) is dropped,
# not counted as an endless trail; "moves=" says how many pairs were seen.
pp13_trail() {
  python3 - "$RUN_TMP/harness.log" "$1" <<'PY'
import json, statistics, sys
host, deltas = None, []
for line in open(sys.argv[1]).readlines()[int(sys.argv[2]):]:
    try:
        e = json.loads(line)
    except ValueError:
        continue
    if e.get("ev") != "configure":
        continue
    if e["who"] == "host":
        host = e["t"]
    elif host is not None:
        deltas.append(e["t"] - host)
        host = None
ok = bool(deltas) and max(deltas) <= 100
med = round(statistics.median(deltas), 2) if deltas else -1
print(f"trail {'PASS' if ok else 'FAIL'} moves={len(deltas)} median_ms={med} max_ms={round(max(deltas), 2) if deltas else -1}")
PY
}

case_pp13() {
  local n="$1" out="$2" i hb from
  keylog_harness || { echo "run=0 FAIL setup" >>"$out"; return; }
  for i in $(seq "$n"); do
    pp13_state "fullscreen run=$i" "$out" fullscreen
    pp13_state "maximized run=$i" "$out" maximized_vert,maximized_horz
    pp13_desktop "desktop2 run=$i" "$out"
    hb="$(hidden_count)"
    xdotool windowmove "$HOST" "$((100 + (i % 5) * 37))" "$((60 + (i % 4) * 23))"
    check_pane_rect "move run=$i" "$out" "$hb"
  done
  xrandr --setmonitor LEFT 700/185x900/238+0+0 screen >/dev/null 2>&1
  xrandr --setmonitor RIGHT 700/185x900/238+700+0 none >/dev/null 2>&1
  hb="$(hidden_count)"
  xdotool windowmove "$HOST" 400 80
  check_pane_rect "monitor_split" "$out" "$hb"
  shot "pp13-monitors-1.png"
  echo "mixed_dpi NOT_SHOWN Xvfb has one screen and one DPI; per-monitor scale needs real outputs" >>"$out"
  xrandr --delmonitor LEFT >/dev/null 2>&1; xrandr --delmonitor RIGHT >/dev/null 2>&1
  from="$(wc -l <"$RUN_TMP/harness.log")"
  for i in $(seq 20); do
    xdotool windowmove "$HOST" "$((100 + (i % 5) * 30))" "$((60 + (i % 4) * 20))"
    sleep 0.08
  done
  pp13_trail "$from" >>"$out"
  stop_harness
}

# PP3: ASAP minimized gives the pane hidden; keys typed then never reach the program.
case_minimize() {
  local n="$1" out="$2" klog="$RUN_TMP/klog.txt" i hb kb kd view
  keylog_harness || { echo "run=0 FAIL setup" >>"$out"; return; }
  for i in $(seq "$n"); do
    click_pane
    hb="$(hidden_count)"; kb="$(key_count "$klog")"
    send minimize; sleep 0.4
    view=0; is_viewable "$BOX" && view=1
    xdotool type --delay 2 "$TYPED50"; sleep 0.1
    kd=$(($(key_count "$klog") - kb))
    verdict "$out" "minimized run=$i" "$([ "$view" -eq 0 ] && [ "$(hidden_count)" -gt "$hb" ] && [ "$kd" -eq 0 ] && echo 1 || echo 0)" \
      "box_viewable=$view hidden_states=$(($(hidden_count) - hb)) program_keys=$kd"
    send restore; sleep 0.4
    send place; wait_log '"ev":"placed"' 20
    hb="$(hidden_count)"
    check_pane_rect "restored run=$i" "$out" "$hb"
  done
  stop_harness
}

wait_gone() { for _ in $(seq 30); do kill -0 "$1" 2>/dev/null || return 0; sleep 0.1; done; return 1; }

# PP3 under main's own wiring: after <event> the program is back on the root, alive, no container is
# left, and once the program and (for close/quit) ASAP are gone the root has its children back.
case_pp3() {
  local event="$1" n="$2" out="$3" i ref kpid par alive held after
  for i in $(seq "$n"); do
    ref="$(root_children)"
    : >"$RUN_TMP/klog.txt"
    start_harness "$(keylog_cmd "$RUN_TMP/klog.txt")" keylog views || { echo "run=$i FAIL harness" >>"$out"; stop_harness; continue; }
    case "$event" in crash | reload) ref="$(root_children)" ;; esac
    open_and_place || { echo "run=$i FAIL setup $(grep -o '"reason":"[a-z_]*"' "$RUN_TMP/harness.log" | tail -1)" >>"$out"; stop_harness; continue; }
    kpid="$(pid_of "$PROG")"
    send "$event"
    sleep 1.5
    alive=0; kill -0 "$kpid" 2>/dev/null && alive=1
    par="$(parent_id "$PROG")"
    held="$(containers)"
    case "$event" in closeWindow | quit) wait_gone "$HARNESS_PID" ;; esac
    kill "$kpid" 2>/dev/null; wait_gone "$kpid"; sleep 0.4
    case "$event" in crash | reload) ;; *) stop_harness; sleep 0.3 ;; esac
    after="$(root_children)"
    verdict "$out" "run=$i" "$([ "$alive" -eq 1 ] && [ "$par" -ne "$BOX" ] && [ "$held" -eq 0 ] && [ "$after" -eq "$ref" ] && echo 1 || echo 0)" \
      "program_alive=$alive parent=$par box=$BOX containers=$held root_children_delta=$((after - ref))"
    stop_harness
  done
}

listener_counts() { grep '"ev":"listeners"' "$RUN_TMP/harness.log" | tail -1 | sed 's/.*"gone"/"gone"/; s/}$//'; }

# PP3: the views connection is killed twice (xkill on the container) and reopened; the window keeps
# one listener of each kind.
case_pp3_listeners() {
  local n="$1" out="$2" i l0 l2
  for i in $(seq "$n"); do
    : >"$RUN_TMP/klog.txt"
    harness_open "$(keylog_cmd "$RUN_TMP/klog.txt")" keylog views || { echo "run=$i FAIL setup" >>"$out"; stop_harness; continue; }
    send listeners; wait_log '"ev":"listeners"' 20; l0="$(listener_counts)"
    xkill -id "$BOX" >/dev/null 2>&1; sleep 0.5
    open_and_place || { echo "run=$i FAIL reopen1" >>"$out"; stop_harness; continue; }
    xkill -id "$BOX" >/dev/null 2>&1; sleep 0.5
    open_and_place || { echo "run=$i FAIL reopen2" >>"$out"; stop_harness; continue; }
    send listeners; sleep 0.3; l2="$(listener_counts)"
    verdict "$out" "run=$i" "$([ -n "$l0" ] && [ "$l0" = "$l2" ] && echo 1 || echo 0)" "first={$l0} after_two_reconnects={$l2}"
    stop_harness
    sweep_programs
  done
}

# The programs the rig launched and left on the root (keylog, keylog2, keylog3, kate) are closed
# between runs and after every case: a leftover window is what the window manager activates when
# ASAP minimizes, and its keys land in the next case's shared klog.txt. Only windows on the rig's
# own display are found, so only processes the rig started are signalled.
sweep_programs() {
  local w p
  for w in $(xdotool search --classname '^(keylog[0-9]*|kate)$' 2>/dev/null); do
    p="$(pid_of "$w")"; [ "$p" -gt 0 ] && kill "$p" 2>/dev/null
  done
  sleep 0.2
}

# PP14: open, place and close <n> times; every close leaves 0 containers, and the root ends with
# the children it started with.
case_pp14() {
  local n="$1" out="$2" i ref before
  keylog_harness || { echo "run=0 FAIL setup" >>"$out"; return; }
  send close; wait_log '"ev":"closed"' 30; sleep 0.5
  ref="$(root_children)"
  for i in $(seq "$n"); do
    before="$(grep -c '"ev":"closed"' "$RUN_TMP/harness.log")"
    open_and_place || { echo "run=$i FAIL open" >>"$out"; continue; }
    send close
    for _ in $(seq 30); do [ "$(grep -c '"ev":"closed"' "$RUN_TMP/harness.log")" -gt "$before" ] && break; sleep 0.1; done
    sleep 0.3
    verdict "$out" "run=$i" "$([ "$(containers)" -eq 0 ] && [ "$(root_children)" -eq "$ref" ] && echo 1 || echo 0)" \
      "containers=$(containers) root_children_delta=$(($(root_children) - ref))"
  done
  stop_harness
}

# PP12: main's own gate (views wiring) answers each session with the reason the table names.
pp12_row() {
  local label="$1" want="$2" out="$3" got
  : >"$RUN_TMP/klog.txt"
  if ! start_harness "$(keylog_cmd "$RUN_TMP/klog.txt")" keylog views; then
    echo "$label FAIL harness_did_not_start" >>"$out"; stop_harness; return
  fi
  send available; wait_log '"ev":"available"' 50
  got="$(grep '"ev":"available"' "$RUN_TMP/harness.log" | tail -1 | sed -n 's/.*"reason":"\([a-z0-9_]*\)".*/\1/p')"
  grep -q '"ev":"available","available":true' "$RUN_TMP/harness.log" && got="available"
  verdict "$out" "$label" "$([ "$got" = "$want" ] && echo 1 || echo 0)" "want=$want got=${got:-none}"
  [ "$got" = "$want" ] || { tail -3 "$RUN_TMP/harness.log"; tail -3 "$RUN_TMP/harness.err"; } | sed "s/^/  $label: /" >>"$out"
  stop_harness
}

case_pp12() {
  local out="$2" here ffm="$RUN_TMP/ffm-config"
  case " $ADMITTED_WMS " in *" $WM "*) here=available ;; *) here=wm_not_measured ;; esac
  [ "$WM" = none ] && here=no_wm
  pp12_row "this_wm=$WM" "$here" "$out"
  mkdir -p "$ffm"; printf '[Windows]\nFocusPolicy=FocusFollowsMouse\n' >"$ffm/kwinrc"
  [ "$WM" = kwin ] && XDG_CONFIG_HOME="$ffm" pp12_row "kwin_focus_follows_mouse" focus_policy_not_measured "$out"
  ASAP_PROGRAM_PANES=0 pp12_row "opt_in_off" off "$out"
  XDG_SESSION_TYPE=wayland pp12_row "session_type_wayland" not_x11_session "$out"
  WAYLAND_DISPLAY=wayland-rig pp12_row "wayland_display_set" wayland "$out"
}
