#!/bin/sh
# /usr/bin/git in the smoke image: records each run's argv (one line, tab-separated) for the
# Source Control steps' no-network check (WB35), then runs the image's own git.
# It execs git.real, never /usr/lib/git-core/git, which can lead back to /usr/bin/git.
printf '%s\t' "$@" >>/tmp/git-argv.log
printf '\n' >>/tmp/git-argv.log
exec /usr/bin/git.real "$@"
