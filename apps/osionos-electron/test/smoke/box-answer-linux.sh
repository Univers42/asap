#!/usr/bin/env bash
# box-answer-linux.sh yes|no — answers main's native box on an X display with no window manager (Xvfb), for the
# packaged smokes: the page cannot press it, by design. Measured on Electron 44.8.0 (0.6.56, Xvfb, 2026-12-15):
# the box is a nameless "osionos.bin" toplevel; Escape picks the first button (the refusal), Tab then Return the
# second (yes). Caveat: picks the first such window; with two boxes up it may answer the wrong one, and a
# window manager or a GTK theme that reorders buttons breaks the Tab count.
set -euo pipefail
answer=${1:?usage: box-answer-linux.sh yes|no}
for _ in $(seq 1 20); do
  win=$(xwininfo -root -children | awk '/"osionos.bin"/ && /\(has no name\)/ && !/10x10/ {print $1; exit}')
  [ -n "$win" ] && break
  sleep 0.25
done
[ -n "${win:-}" ] || { echo "box-answer: no box within 5 s" >&2; exit 1; }
if [ "$answer" = yes ]; then xdotool windowfocus --sync "$win" key Tab Return; else xdotool windowfocus --sync "$win" key Escape; fi
