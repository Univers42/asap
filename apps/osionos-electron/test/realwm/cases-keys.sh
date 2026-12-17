#!/usr/bin/env bash
# PP7: where the keyboard goes when a program is held in a pane. Sourced by run.sh after lib.sh;
# each case_<name> <n> <out> appends one "run=<i> PASS|FAIL <values>" line per run to <out>.
# Caveat: "0 keys reached the program" counts KeyPress events the keylog window received; a key the
# server delivered to a window the rig does not watch is invisible here, which is why PP7c also
# watches a second program under the pointer.

keylog_harness() {
  : >"$RUN_TMP/klog.txt"
  harness_open "$(keylog_cmd "$RUN_TMP/klog.txt")" keylog "${WIRING:-panes}"
}

case_pp7a() {
  local n="$1" out="$2" klog="$RUN_TMP/klog.txt" i before delta
  keylog_harness || { echo "run=0 FAIL setup" >>"$out"; return; }
  for i in $(seq "$n"); do
    before="$(key_count "$klog")"
    click_pane
    xdotool type --delay 2 "$TYPED50"
    sleep 0.1
    delta=$(($(key_count "$klog") - before))
    verdict "$out" "run=$i" "$([ "$delta" -eq 50 ] && echo 1 || echo 0)" "keys=$delta"
  done
  stop_harness
}

case_pp7b() {
  local n="$1" out="$2" klog="$RUN_TMP/klog.txt" i kb fb kd fd
  keylog_harness || { echo "run=0 FAIL setup" >>"$out"; return; }
  for i in $(seq "$n"); do
    click_pane
    kb="$(key_count "$klog")"; fb="$(field_len)"
    click_at "$((200 + (i % 7) * 15))" 32
    sleep 0.45
    xdotool type --delay 2 "$TYPED50"
    sleep 0.1
    kd=$(($(key_count "$klog") - kb)); fd=$(($(field_len) - fb))
    verdict "$out" "run=$i" "$([ "$kd" -eq 0 ] && [ "$fd" -eq 50 ] && echo 1 || echo 0)" "program_keys=$kd field_delta=$fd"
  done
  stop_harness
}

# A second program sits under the pointer: if hiding a focused pane let the focus fall to the root
# or follow the pointer, its keys would land there.
case_pp7c() {
  local n="$1" out="$2" k2="$RUN_TMP/k2.txt" i hits k2b k2d root
  : >"$k2"
  node "$DIR/keylog.mjs" --x 20 --y 20 --w 180 --h 120 --class keylog2 >"$k2" 2>/dev/null &
  PIDS+=($!)
  keylog_harness || { echo "run=0 FAIL setup" >>"$out"; return; }
  root="$(root_id)"
  for i in $(seq "$n"); do
    click_pane
    send hide
    hits=0
    for _ in 1 2 3 4 5; do
      [ "$(focus_win)" -eq "$root" ] && hits=$((hits + 1))
      sleep 0.04
    done
    k2b="$(key_count "$k2")"
    xdotool mousemove 60 60
    xdotool type --delay 2 "$TYPED50"
    sleep 0.05
    k2d=$(($(key_count "$k2") - k2b))
    verdict "$out" "run=$i" "$([ "$hits" -eq 0 ] && [ "$k2d" -eq 0 ] && echo 1 || echo 0)" "root_focus_samples=$hits pointer_program_keys=$k2d active=$(active_win)"
    send place
    wait_log '"ev":"placed"' 20
  done
  stop_harness
}

case_pp7c2() {
  local n="$1" out="$2" klog="$RUN_TMP/klog.txt" i kb fb kd fd tp
  keylog_harness || { echo "run=0 FAIL setup" >>"$out"; return; }
  click_field
  for i in $(seq "$n"); do
    kb="$(key_count "$klog")"; fb="$(field_len)"
    xdotool type --delay 5 "abcde" &
    tp=$!
    send hide
    sleep 0.03
    send place
    wait "$tp" 2>/dev/null
    sleep 0.05
    kd=$(($(key_count "$klog") - kb)); fd=$(($(field_len) - fb))
    verdict "$out" "run=$i" "$([ "$kd" -eq 0 ] && [ "$fd" -eq 5 ] && echo 1 || echo 0)" "program_keys=$kd field_delta=$fd"
  done
  stop_harness
}

# PP7d: an ASAP dialog opens while the program has the keyboard; the pane must be hidden before
# it and the keys typed next must not reach the program.
case_pp7d() {
  local n="$1" out="$2" klog="$RUN_TMP/klog.txt" i kb kd shown
  keylog_harness || { echo "run=0 FAIL setup" >>"$out"; return; }
  for i in $(seq "$n"); do
    click_pane
    kb="$(key_count "$klog")"
    send dialog
    sleep 0.3
    shown=0; is_viewable "$BOX" && shown=1
    [ "$i" -eq 1 ] && shot "pp7d-1.png"
    xdotool type --delay 2 "$TYPED50"
    sleep 0.1
    kd=$(($(key_count "$klog") - kb))
    verdict "$out" "run=$i" "$([ "$kd" -eq 0 ] && [ "$shown" -eq 0 ] && echo 1 || echo 0)" \
      "program_keys=$kd box_viewable=$shown active=$(active_win) host=$HOST"
    xdotool key Escape
    sleep 0.15
    send place
    wait_log '"ev":"placed"' 20
  done
  stop_harness
}

# PP7e: alt-tab activates the host, not the container (the ruling's test records the activated id
# after each switcher step). From a pane with the keys, two steps reach the host and none lands on
# the container. Programs earlier cases left at the root are fair stops on the way (alt-tab from
# ASAP may well go to the previous app first). The taskbar half is the container's state, recorded.
case_pp7e() {
  local n="$1" out="$2" i a0 a1 a2
  keylog_harness || { echo "run=0 FAIL setup" >>"$out"; return; }
  for i in $(seq "$n"); do
    wmctrl -i -a "$HOST"; sleep 0.2
    click_pane
    a0="$(active_win)"
    switch_window; sleep 0.4
    a1="$(active_win)"
    switch_window; sleep 0.4
    a2="$(active_win)"
    verdict "$out" "run=$i" "$([ "$a0" -eq "$BOX" ] && [ "$a1" -ne "$BOX" ] && [ "$a2" -ne "$BOX" ] && { [ "$a1" -eq "$HOST" ] || [ "$a2" -eq "$HOST" ]; } && echo 1 || echo 0)" \
      "after_click=$a0 after_tab1=$a1 after_tab2=$a2 host=$HOST box=$BOX"
  done
  echo "client_list=$(xprop -root _NET_CLIENT_LIST 2>/dev/null | cut -d'#' -f2) host=$HOST box=$BOX" >>"$out"
  echo "box_state=$(xprop -id "$BOX" _NET_WM_STATE 2>/dev/null | cut -d'=' -f2) box_type=$(xprop -id "$BOX" _NET_WM_WINDOW_TYPE 2>/dev/null | cut -d'=' -f2)" >>"$out"
  stop_harness
}
