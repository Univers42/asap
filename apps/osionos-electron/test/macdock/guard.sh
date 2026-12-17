#!/bin/sh
# Sourced by every Mac driver before each batch (ruling S10, MD22): refuses a locked console or an
# owner who touched the machine in the last MIN_IDLE seconds, and keeps the display awake while
# the batch runs. Usage: . ./guard.sh; guard_batch || exit $?; ... ; guard_release
# Node drivers run it as a command instead: sh guard.sh check (exit 0, 3 locked, 4 owner active),
# or sh guard.sh locked (lock only) for every batch after the driver's own first synthetic event.
# Caveat: idle is HIDIdleTime, the last keyboard/pointer event. An owner reading the screen
# without touching anything still looks idle, and a batch longer than the caffeinate window
# (CAFFEINATE_S, default 600 s) can let the display sleep and lock mid-run. Re-run the guard
# per batch, never once per session.
# Caveat: pointer.js posts at the HID tap, which resets HIDIdleTime, so after a driver's first
# event the idle test cannot tell the owner from the driver; later batches check the lock only and
# an owner who starts typing mid-run is not detected (the README asks for an unattended machine).
MIN_IDLE=${MIN_IDLE:-120}
CAFFEINATE_S=${CAFFEINATE_S:-600}
GUARD_CAFFEINATE=""
guard_check() {
  if ioreg -n Root -d1 | grep 'CGSSessionScreenIsLocked"=Yes' >/dev/null; then
    echo "ABORT console locked"; return 3
  fi
  [ "${1:-}" = lock-only ] && return 0
  idle=$(ioreg -c IOHIDSystem | awk '/HIDIdleTime/ {print int($NF/1e9); exit}')
  if [ "${idle:-0}" -lt "$MIN_IDLE" ]; then
    echo "ABORT owner active idle=${idle:-unknown}s < ${MIN_IDLE}s"; return 4
  fi
  return 0
}
guard_batch() {
  guard_check || return $?
  if [ -z "$GUARD_CAFFEINATE" ] || ! kill -0 "$GUARD_CAFFEINATE" 2>/dev/null; then
    caffeinate -d -t "$CAFFEINATE_S" & GUARD_CAFFEINATE=$!
  fi
  return 0
}
guard_release() {
  [ -n "$GUARD_CAFFEINATE" ] && kill "$GUARD_CAFFEINATE" 2>/dev/null
  GUARD_CAFFEINATE=""
}
if [ "$(basename -- "$0")" = guard.sh ]; then
  case "${1:-}" in
    check) guard_check; exit $? ;;
    locked) guard_check lock-only; exit $? ;;
  esac
fi
