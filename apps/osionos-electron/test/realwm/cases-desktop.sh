#!/usr/bin/env bash
# PP9 (native half), PP2 and PP10: the held program among the other windows of the desktop, and
# what is left of it when ASAP dies or the tab closes. Sourced by run.sh after lib.sh and
# cases-keys.sh; each case appends one PASS|FAIL line per run to <out>.
# Caveat: "kate keeps its unsaved text" is read from the "*" kate puts in its title for a modified
# document; a kate that stopped marking modified documents would read as a FAIL, never as a PASS.

# PP9: a dialog of ASAP's own stacks above the container, or the panes hid before it showed (PP7d:
# main's boxes go through the cover, so here the container is unmapped and out of the stacking).
case_pp9_dialog() {
  local n="$1" out="$2" i dlg bp dp bv back
  keylog_harness || { echo "run=0 FAIL setup" >>"$out"; return; }
  for i in $(seq "$n"); do
    send dialog
    sleep 0.25
    dlg="$(xdotool search --name "ASAP Dialog" 2>/dev/null | tail -1)"
    bp="$(stacking_pos "$BOX")"; dp="$(stacking_pos "${dlg:-0}")"
    bv=0; is_viewable "$BOX" && bv=1
    [ "$i" -eq 1 ] && shot "pp9-dialog-1.png"
    xdotool key Escape
    sleep 0.15
    back=0; is_viewable "$BOX" && back=1
    verdict "$out" "run=$i" "$([ "$dp" -gt 0 ] && [ "$back" -eq 1 ] && { [ "$bv" -eq 0 ] || [ "$dp" -gt "$bp" ]; } && echo 1 || echo 0)" \
      "dialog_pos=$dp box_pos=$bp box_viewable=$bv box_back=$back"
  done
  stop_harness
}

# PP9: a third program raised over ASAP goes above the container too, and the pane stays drawn
# while it is active: KWin hides a utility window 200 ms after its main window stops being active
# (VS Code's pane went blank behind a KWallet prompt, sweep of 0.6.110), so it is read at 0.6 s.
case_pp9_raise() {
  local n="$1" out="$2" k3="$RUN_TMP/k3.txt" i w3 bp p3 p bv pv
  : >"$k3"
  node "$DIR/keylog.mjs" --x 350 --y 250 --w 360 --h 240 --class keylog3 >"$k3" 2>/dev/null &
  p=$!; PIDS+=("$p")
  sleep 0.4
  w3="$(xdotool search --classname '^keylog3$' 2>/dev/null | head -1)"
  keylog_harness || { echo "run=0 FAIL setup" >>"$out"; return; }
  for i in $(seq "$n"); do
    pv=0; is_viewable "$BOX" && pv=1
    xdotool windowactivate "$w3" 2>/dev/null
    sleep 0.15
    bp="$(stacking_pos "$BOX")"; p3="$(stacking_pos "${w3:-0}")"
    sleep 0.45
    bv=0; is_viewable "$BOX" && bv=1
    [ "$i" -eq 1 ] && shot "pp9-raise-1.png"
    verdict "$out" "run=$i" "$([ "$p3" -gt "$bp" ] && [ "$bp" -gt 0 ] && [ "$bv" -eq 1 ] && echo 1 || echo 0)" \
      "third_pos=$p3 box_pos=$bp box_viewable_before=$pv box_viewable=$bv active=$(active_win) third=$w3"
    xdotool windowactivate "$HOST" 2>/dev/null
    sleep 0.5
  done
  kill "$p" 2>/dev/null
  stop_harness
}

# Kate is launched as its shelf entry runs it (Exec=kate -b %U): without -b it forks and exits, and a
# launch that forks is a handoff (QC1), so it would open outside and never be held.
kate_title() { xprop -id "$1" _NET_WM_NAME 2>/dev/null | sed -n 's/.*= "\(.*\)"/\1/p'; }

# PP2: A = ASAP's window connection, B = the connection that owns the container, kill9 = both.
case_pp2() {
  local mode="$1" n="$2" out="$3" i kpid par title alive view bpar
  for i in $(seq "$n"); do
    harness_open '["kate","-b","-n"]' kate "${WIRING:-panes}" || { echo "run=$i FAIL open_failed" >>"$out"; stop_harness; continue; }
    kpid="$(pid_of "$PROG")"
    click_pane
    xdotool key ctrl+n; sleep 0.3
    xdotool type --delay 10 "unsaved text"
    sleep 0.3
    # The frame the window manager put around the container: the save-set must not hand kate to it.
    bpar="$(parent_id "$BOX")"
    case "$mode" in
      killA) xkill -id "$HOST" >/dev/null 2>&1 ;;
      killB) xkill -id "$BOX" >/dev/null 2>&1 ;;
      kill9) kill -9 "$HARNESS_PID" 2>/dev/null ;;
    esac
    sleep 2
    alive=0; kill -0 "$kpid" 2>/dev/null && alive=1
    view=0; is_viewable "$PROG" && view=1
    par="$(parent_id "$PROG")"
    title="$(kate_title "$PROG")"
    [ "$i" -eq 1 ] && shot "pp2-$mode-1.png"
    verdict "$out" "run=$i" "$([ "$alive" -eq 1 ] && [ "$view" -eq 1 ] && [ "$par" -ne "$BOX" ] && [[ "$title" == *"*"* ]] && echo 1 || echo 0)" \
      "alive=$alive viewable=$view parent=$par box=$BOX boxparent=$bpar containers=$(containers) title=$title"
    end_unsaved "$kpid"
    stop_harness
  done
}

kate_windows() { xdotool search --onlyvisible --pid "$1" 2>/dev/null | wc -l; }

# Kate asks twice on a modified document even with no ASAP (the control row below: a WM close,
# Escape, a second "Close Document" prompt), so prompts are answered until the count is back
# where it was, at most 3 Escapes. Prints the number of Escapes it took (4 = never).
answer_prompts() {
  local kpid="$1" want="$2" k
  for k in 1 2 3; do
    xdotool key Escape; sleep 0.5
    [ "$(kate_windows "$kpid")" -le "$want" ] && { echo "$k"; return; }
  done
  echo 4
}

# PP10: a program that ignores the close ask ends on the desktop, alive; kate's save prompt shows
# and can be answered (Escape = Cancel) and kate keeps the unsaved text (the title keeps its *).
case_pp10() {
  local n="$1" out="$2" i kpid par view before during escapes title
  for i in $(seq "$n"); do
    harness_open "[\"node\",\"$DIR/keylog.mjs\",\"--ignore-delete\"]" keylog "${WIRING:-panes}" || { echo "ignore run=$i FAIL setup" >>"$out"; stop_harness; continue; }
    kpid="$(pid_of "$PROG")"
    send close
    sleep 1.8
    par="$(parent_id "$PROG")"; view=0; is_viewable "$PROG" && view=1
    verdict "$out" "ignore run=$i" "$(kill -0 "$kpid" 2>/dev/null && [ "$view" -eq 1 ] && [ "$par" -ne "$BOX" ] && echo 1 || echo 0)" "viewable=$view parent=$par box=$BOX"
    kill "$kpid" 2>/dev/null
    stop_harness
  done
  pp10_control "$out"
  for i in $(seq "$((n > 5 ? 5 : n))"); do
    harness_open '["kate","-b","-n"]' kate "${WIRING:-panes}" || { echo "kate run=$i FAIL setup" >>"$out"; stop_harness; continue; }
    kpid="$(pid_of "$PROG")"
    click_pane; xdotool key ctrl+n; sleep 0.3; xdotool type --delay 10 "unsaved"; sleep 0.3
    before="$(kate_windows "$kpid")"
    send close
    sleep 2
    during="$(kate_windows "$kpid")"
    [ "$i" -eq 1 ] && shot "pp10-kate-1.png"
    escapes="$(answer_prompts "$kpid" "$before")"
    title="$(kate_title "$PROG")"
    verdict "$out" "kate run=$i" "$(kill -0 "$kpid" 2>/dev/null && [ "$during" -gt "$before" ] && [ "$escapes" -le 3 ] && [[ "$title" == *"*"* ]] && echo 1 || echo 0)" \
      "visible_windows before=$before prompt=$during escapes=$escapes title=$title parent=$(parent_id "$PROG") box=$BOX"
    end_unsaved "$kpid"
    stop_harness
  done
}

# The same close with no ASAP in the way: kate on the desktop, closed by the window manager.
pp10_control() {
  local out="$1" kpid w before during escapes
  kate -n >/dev/null 2>&1 &
  PIDS+=("$!")
  # The window's _NET_WM_PID is not $! (kate re-execs), so the window is found by class.
  for _ in $(seq 150); do w="$(xdotool search --onlyvisible --classname '^kate$' 2>/dev/null | head -1)"; [ -n "$w" ] && break; sleep 0.2; done
  [ -n "${w:-}" ] || { echo "control FAIL no_window" >>"$out"; return; }
  sleep 1
  kpid="$(pid_of "$w")"
  xdotool windowactivate --sync "$w"; xdotool key ctrl+n; sleep 0.3; xdotool type --delay 10 "unsaved"; sleep 0.3
  before="$(kate_windows "$kpid")"
  wmctrl -ic "$(printf '0x%x' "$w")"; sleep 2
  during="$(kate_windows "$kpid")"
  escapes="$(answer_prompts "$kpid" "$before")"
  echo "control no_asap visible_windows before=$before prompt=$during escapes=$escapes" >>"$out"
  end_unsaved "$kpid"
}

# T-LP2a (LP2): a keylog of the entry's class already runs, and the launch only asks it for a new
# window, the way a second kate hands off to the first and exits. That window is not held and
# nothing is sent to it: it stays mapped outside any container, its process outlives ASAP's quit
# (keylog exits on WM_DELETE_WINDOW), and the open reports opened_outside.
case_lp2a() {
  local n="$1" out="$2" dlog="$RUN_TMP/decoy.txt" i dp w reason boxed shown alive
  for i in $(seq "$n"); do
    : >"$dlog"
    node "$DIR/keylog.mjs" --map-on-signal >"$dlog" 2>/dev/null &
    dp=$!; PIDS+=("$dp")
    for _ in $(seq 50); do grep -q armed "$dlog" && break; sleep 0.1; done
    if ! start_harness "[\"sh\",\"-c\",\"kill -USR2 $dp; sleep 1\"]" keylog "${WIRING:-panes}"; then
      echo "run=$i FAIL setup" >>"$out"; kill "$dp" 2>/dev/null; wait "$dp" 2>/dev/null; continue
    fi
    send open
    # LP12 lets the search wait out FIND_MS (15 s) when a process it cannot read started meanwhile
    # (a late answer, never a wrong one): wait past it, or that run reads as no reason at all.
    wait_log '"ev":"open_failed"' 200
    reason="$(grep -o '"reason":"[a-z_]*"' "$RUN_TMP/harness.log" | tail -1 | cut -d'"' -f4)"
    w="$(xdotool search --classname '^keylog$' 2>/dev/null | head -1)"
    boxed="$(containers)"
    shown=0; [ -n "$w" ] && is_viewable "$w" && shown=1
    stop_harness
    sleep 0.3
    alive=0; kill -0 "$dp" 2>/dev/null && alive=1
    verdict "$out" "run=$i" "$([ "$reason" = opened_outside ] && [ "$boxed" -eq 0 ] && [ "$shown" -eq 1 ] && [ "$alive" -eq 1 ] && echo 1 || echo 0)" \
      "reason=${reason:-none} containers=$boxed decoy_shown=$shown decoy_alive=$alive"
    kill "$dp" 2>/dev/null; wait "$dp" 2>/dev/null
  done
}

# The pids of the processes that carry launch token <token>, read from /proc. Only a token this
# rig's harness made matches, so only processes the rig started are named.
token_pids() {
  [ -n "$1" ] || return 0
  grep -lzsxF "ASAP_LAUNCH_TOKEN=$1" /proc/[0-9]*/environ 2>/dev/null | cut -d/ -f3
}

# T-LP9 (LP9): closing the tab of a held `konsole -e vim <file>` holding an unsaved edit hands
# konsole back to the desktop ("released":true) instead of asking it to close: asked, konsole ends
# vim with no prompt and the edit is lost (5/5, kwin and xfwm4). After the close the window is
# viewable outside the container, every launch-token process still runs, the file is untouched and
# no container is left; then `:wq` typed into the released window writes the edit, so it survived.
# Caveat: vim's swap file stands for "vim has loaded the file" and the edit is typed through XTEST
# 0.5 s before the close; an edit that has not landed by then, or a WM that refuses to activate the
# released window, reads as FAIL (saved=0), never as a PASS.
case_lp9() {
  local n="$1" out="$2" i f kpid tok left released view par boxed before after p
  for i in $(seq "$n"); do
    f="$RUN_TMP/lp9-$i.txt"; echo original >"$f"
    HARNESS_TERMINAL=1 harness_open "[\"konsole\",\"-e\",\"vim\",\"$f\"]" konsole "${WIRING:-panes}" || { echo "run=$i FAIL setup" >>"$out"; stop_harness; continue; }
    kpid="$(pid_of "$PROG")"
    tok="$(tr '\0' '\n' <"/proc/$kpid/environ" 2>/dev/null | sed -n 's/^ASAP_LAUNCH_TOKEN=//p')"
    for _ in $(seq 50); do [ -e "$RUN_TMP/.lp9-$i.txt.swp" ] && break; sleep 0.1; done
    click_pane
    xdotool key i; xdotool type --delay 20 "EDITED"; xdotool key Escape
    sleep 0.5
    send close
    wait_log '"ev":"closed"' 50
    released=0; grep '"ev":"closed"' "$RUN_TMP/harness.log" | tail -1 | grep -q '"released":true' && released=1
    sleep 0.5
    left="$(token_pids "$tok")"
    view=0; par=0
    if xwininfo -id "$PROG" >/dev/null 2>&1; then is_viewable "$PROG" && view=1; par="$(parent_id "$PROG")"; fi
    boxed="$(containers)"
    before="$(cat "$f")"
    xdotool windowactivate --sync "$PROG" 2>/dev/null
    xdotool key Escape; xdotool type --delay 20 ":wq"; xdotool key Return
    for _ in $(seq 40); do grep -q EDITED "$f" && break; sleep 0.1; done
    after="$(cat "$f")"
    verdict "$out" "run=$i" "$([ -n "$tok" ] && [ "$released" -eq 1 ] && [ -n "$left" ] && [ "$view" -eq 1 ] && [ "$par" -ne "$BOX" ] && [ "$boxed" -eq 0 ] && [ "$before" = original ] && [ "$after" = EDITEDoriginal ] && echo 1 || echo 0)" \
      "released=$released token_procs=$(echo "$left" | grep -c .) viewable=$view parent=$par box=$BOX containers=$boxed file_at_close=$before saved=$after"
    for _ in $(seq 20); do [ -z "$(token_pids "$tok")" ] && break; sleep 0.1; done
    for p in $(token_pids "$tok"); do kill "$p" 2>/dev/null; done
    [ -z "$tok" ] && [ -n "$kpid" ] && [ "$kpid" -gt 0 ] && kill "$kpid" 2>/dev/null
    stop_harness
  done
}
