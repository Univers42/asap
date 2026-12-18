#!/usr/bin/env bash
# Measures program panes under a real window manager: run.sh <kwin|xfwm4|none> <case|all> [runs].
# Each case writes <results>/<wm>/<case>.txt (one PASS|FAIL line per run) and wm.txt; results go to
# $REALWM_RESULTS (default $TMPDIR/realwm-results). Only processes this script started are touched:
# a private Xvfb on a display >= 300, its own session bus and a throwaway HOME.
set -u

# shellcheck source=lib.sh
. "$(dirname "${BASH_SOURCE[0]}")/lib.sh"
# shellcheck source=cases-keys.sh
. "$DIR/cases-keys.sh"
# shellcheck source=cases-desktop.sh
. "$DIR/cases-desktop.sh"
# shellcheck source=cases-place.sh
. "$DIR/cases-place.sh"

isolate "$@"
trap cleanup EXIT
mkdir -p "$RUN_TMP"
ELECTRON="$(electron_bin)"
export ASAP_PROGRAM_PANES=1

# Mirrors MEASURED_WMS in desktop-program-gate.js: main's own wiring refuses any other WM, so its
# views-wiring cases are recorded as SKIP there rather than as a failure of the WM.
ADMITTED_WMS="kwin"
ALL_CASES="pp7a pp7b pp7c pp7c2 pp7d pp7e pp9-dialog pp9-raise pp2-killA pp2-killB pp2-kill9 pp10 pp13 minimize pp3-crash pp3-reload pp3-closeWindow pp3-quit pp3-listeners pp14 pp12 lp2a lp9"

default_runs() {
  case "$1" in
    pp2-*) echo 20 ;; pp10 | pp3-crash | pp3-reload | pp3-closeWindow | pp3-quit) echo 10 ;;
    pp13 | minimize | lp2a | lp9) echo 20 ;; pp3-listeners | pp12) echo 1 ;; *) echo 50 ;;
  esac
}

run_case() {
  local name="$1" n="$2" out="$OUT_DIR/$1.txt"
  : >"$out"
  case "$name" in minimize | pp3-*) case " $ADMITTED_WMS " in *" $WM "*) ;; *)
    echo "run=0 SKIP main's gate refuses $WM (wm_not_measured): its views wiring is measured once admitted" >"$out"
    echo "$name: SKIP (views wiring refuses $WM) -> $out"; return ;; esac ;; esac
  case "$name" in
    pp7a | pp7b | pp7c | pp7c2 | pp7d | pp7e) "case_$name" "$n" "$out" ;;
    pp9-dialog) case_pp9_dialog "$n" "$out" ;;
    pp9-raise) case_pp9_raise "$n" "$out" ;;
    pp2-*) case_pp2 "${name#pp2-}" "$n" "$out" ;;
    pp10) case_pp10 "$n" "$out" ;;
    pp13) case_pp13 "$n" "$out" ;;
    pp14) case_pp14 "$n" "$out" ;;
    minimize) WIRING=views case_minimize "$n" "$out" ;;
    pp3-listeners) case_pp3_listeners "$n" "$out" ;;
    pp3-*) case_pp3 "${name#pp3-}" "$n" "$out" ;;
    pp12) case_pp12 "$n" "$out" ;;
    lp2a) case_lp2a "$n" "$out" ;;
    lp9) case_lp9 "$n" "$out" ;;
    *) echo "unknown case: $name (cases: $ALL_CASES)" >&2; return 2 ;;
  esac
  sweep_programs
  echo "$name: $(grep -c ' PASS' "$out") PASS, $(grep -c ' FAIL' "$out") FAIL -> $out"
}

WM="${1:?usage: run.sh <kwin|xfwm4|none> <case|all> [runs]}"
WHICH="${2:-all}"
OUT_DIR="$RESULTS_ROOT/$WM"
mkdir -p "$OUT_DIR"
start_wm "$WM" || exit 3
record_wm "$WM"
[ "$WHICH" = all ] && WHICH="$ALL_CASES"
failed=0
for c in $WHICH; do
  run_case "$c" "${3:-$(default_runs "$c")}" || failed=1
  grep -q ' FAIL' "$OUT_DIR/$c.txt" 2>/dev/null && failed=1
done
exit "$failed"
