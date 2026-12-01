#!/bin/sh
# reaper.sh DIR SOCKET OWNER_PID: clean up a throwaway roost server once the
# test process that owns it is gone, however it went.
#
# test/lib/roost-server.ts starts one per server, before the server, in a
# session of its own. The owner's own stop() normally cleans up first and
# removes DIR; then this exits without doing anything. It acts only when the
# owner died first: a SIGKILL, a crash, a Ctrl-C that ended the test runner
# before its teardown ran. Then it ends every process the run recorded, kills
# the tmux server by its socket (never any other), and removes DIR.
#
# POSIX sh: it runs under dash on Ubuntu. It polls the owner because no
# portable way exists to wait on a process that is not a child; the poll is
# the wait, not a guess at how long something takes.
dir="$1" sock="$2" owner="$3"
[ -n "$dir" ] && [ -n "$sock" ] && [ -n "$owner" ] || { echo "usage: reaper.sh DIR SOCKET OWNER_PID" >&2; exit 2; }
case "$sock" in "$dir"/*) ;; *) echo "reaper.sh: the socket must be inside DIR" >&2; exit 2 ;; esac

# A Ctrl-C goes to the terminal's foreground process group; this runs in its
# own session and must not die with the test it cleans up after. TERM is how
# stop() says "already clean".
trap '' INT HUP
trap 'exit 0' TERM

while kill -0 "$owner" 2>/dev/null && [ -d "$dir" ]; do sleep 0.2; done
[ -d "$dir" ] || exit 0

# kill_recorded SIGNAL: every fake agent's pid, and every pid the run tracked
# (a whole process group when its file says `group`).
kill_recorded() {
  for f in "$dir"/agents/*/pid; do
    [ -f "$f" ] && kill -s "$1" "$(cat "$f")" 2>/dev/null
  done
  for f in "$dir"/pids/*; do
    [ -f "$f" ] || continue
    pid="${f##*/}"
    if [ "$(cat "$f")" = group ]; then
      kill -s "$1" -- "-$pid" 2>/dev/null
    else
      kill -s "$1" "$pid" 2>/dev/null
    fi
  done
}
# any_alive: true while a recorded process is still there.
any_alive() {
  for f in "$dir"/agents/*/pid "$dir"/pids/*; do
    [ -f "$f" ] || continue
    case "$f" in */pid) pid="$(cat "$f")" ;; *) pid="${f##*/}" ;; esac
    kill -0 "$pid" 2>/dev/null && return 0
  done
  return 1
}

kill_recorded TERM
tmux -S "$sock" kill-server 2>/dev/null
i=0
while [ "$i" -lt 100 ] && { tmux -S "$sock" has-session 2>/dev/null || any_alive; }; do
  sleep 0.1
  i=$((i + 1))
done
kill_recorded KILL
rm -rf "$dir"
