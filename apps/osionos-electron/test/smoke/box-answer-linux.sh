#!/usr/bin/env bash
# box-answer-linux.sh yes|no — answers main's native box on an X display with no window manager (Xvfb), for the
# packaged smokes: the page cannot press it, by design. Measured on Electron 44.8.0 (Xvfb, 2026-12-15): a box is
# the one VISIBLE "osionos.bin"-class window (titled, as "Add a machine", or nameless, as "Make writable?");
# Escape picks the first button (the refusal), Tab then Return the second (yes).
# Caveat: picks the first such window at least 60 px tall; with two boxes up it may answer the wrong one, and a
# window manager or a GTK theme that reorders buttons breaks the Tab count.
set -euo pipefail
answer=${1:?usage: box-answer-linux.sh yes|no}
win=""
for _ in $(seq 1 40); do
  for w in $(xdotool search --onlyvisible --classname '^osionos.bin$' 2>/dev/null || true); do
    h=$(xdotool getwindowgeometry "$w" 2>/dev/null | sed -n 's/.*Geometry: [0-9]*x\([0-9]*\).*/\1/p')
    [ "${h:-0}" -ge 60 ] && { win=$w; break; }
  done
  [ -n "$win" ] && break
  sleep 0.25
done
[ -n "$win" ] || { echo "box-answer: no box within 10 s" >&2; exit 1; }
if [ "$answer" = yes ]; then xdotool windowfocus --sync "$win" key Tab Return; else xdotool windowfocus --sync "$win" key Escape; fi
sleep 0.4
