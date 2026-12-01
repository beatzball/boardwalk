#!/usr/bin/env bash
# board-build-throwaway.sh: time `roost status --json`, one `roost read --json`
# and a full `roost events` read on a THROWAWAY roost server, at 10, 30 and 60
# badged, identified panes. Issue #10 item 1; the numbers are in
# docs/findings.md.
#
#   scripts/measure/board-build-throwaway.sh /path/to/roost/bin/roost
#
# It never touches a live server: the socket, HOME and every XDG directory
# are under a fresh `mktemp -d`, the shape roost's own tests/lib.sh uses, and
# the server is killed by its socket path on exit. The socket path ends in
# /roost because roost's state hook acts only on such a socket.
set -u
ROOST_BIN="${1:?usage: board-build-throwaway.sh /path/to/roost/bin/roost}"
work="$(mktemp -d /tmp/bw.XXXX)"   # short: a unix socket path has a ~104-byte limit
s="$work/roost"
export HOME="$work/home" XDG_STATE_HOME="$work/state" XDG_CONFIG_HOME="$work/config" XDG_DATA_HOME="$work/data"
# Replies and events recorded under the temp dir; no saved shapes. The
# ancestry check is skipped because the reports come from this shell, not
# from a process inside each pane (roost's tests do the same).
export ROOST_RECORD_DIR="$work/rec" ROOST_SHAPE_DIR="" ROOST_TEST_SKIP_ANCESTRY=1 ROOST_SOCKET="$s"
unset TMUX TMUX_PANE
mkdir -p "$HOME" "$XDG_STATE_HOME" "$XDG_CONFIG_HOME" "$XDG_DATA_HOME"
trap 'tmux -S "$s" kill-server 2>/dev/null; rm -rf "$work"' EXIT
tmux -S "$s" -f /dev/null new-session -d -x 200 -y 50 'ENV= exec /bin/sh'
spid="$(tmux -S "$s" display -p '#{pid}')"
as_pane() { local p="$1"; shift; env TMUX="$s,$spid,0" TMUX_PANE="$p" "$@"; }
now_ns() { python3 -I -c 'import time; print(time.perf_counter_ns())'; }
# timeit CMD... prints the wall time in ms. It includes one python start
# (about 20 ms on the measuring machine), so small numbers read high.
timeit() { local t0 t1; t0="$(now_ns)"; "$@" >/dev/null 2>&1; t1="$(now_ns)"; echo $(( (t1 - t0) / 1000000 )); }

states=('working' 'done' 'done' 'idle' 'blocked' 'error' 'working' 'done')
n=1
p=""
for target in 10 30 60; do
  while [ "$n" -lt "$target" ]; do
    p="$(tmux -S "$s" new-window -d -P -F '#{pane_id}' 'ENV= exec /bin/sh')"
    as_pane "$p" "$ROOST_BIN" identify --session "sess-$n" --cwd "/work/w$n" --harness claude --transcript "/work/w$n/t.jsonl" >/dev/null 2>&1
    as_pane "$p" "$ROOST_BIN" state "${states[$((n % 8))]}" >/dev/null 2>&1
    n=$((n + 1))
  done
  # The first status after new panes also gives each one its stable ID, so it
  # is slower than the rest; it is printed first and kept apart in findings.
  st=()
  for _ in 1 2 3 4 5; do st+=("$(timeit "$ROOST_BIN" status --json)"); done
  rd="$(timeit "$ROOST_BIN" read --json "$p")"
  ev="$(timeit "$ROOST_BIN" events)"
  cnt="$("$ROOST_BIN" status --json | python3 -I -c 'import json,sys; print(len(json.load(sys.stdin)["panes"]))')"
  echo "panes=$cnt status_ms=${st[*]} read_one_ms=$rd events_all_ms=$ev"
done
