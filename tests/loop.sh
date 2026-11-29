#!/usr/bin/env bash
# SPDX-License-Identifier: MPL-2.0
# Copyright (c) 2026 Cristian Moroaica. This Source Code Form is subject to the
# terms of the Mozilla Public License, v. 2.0. If a copy of the MPL was not
# distributed with this file, You can obtain one at https://mozilla.org/MPL/2.0/.
# The loop runs inside scriptc's event loop: a child process, a request to a
# listening server, a file watch and a setTimeout each arrive on time while
# the window is open, each repaints within 30 ms, a request made by Mullion's
# own HTTP client wakes the loop when its worker has the answer, and closing
# the window ends the process even with the server still listening.
set -uo pipefail
cd "$(dirname "$0")/.."

pass=0
fail=0
check() {
  if [ "$2" = "$3" ]; then
    echo "  ok   $1"
    pass=$((pass + 1))
  else
    echo "  FAIL $1"
    echo "       expected: $3"
    echo "       actual:   $2"
    fail=$((fail + 1))
  fi
}

tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
out=$(LOOP_WATCH="$tmp/watched.json" SDL_VIDEODRIVER=offscreen timeout -k 2 10 ./out/loop 2>"$tmp/err")
code=$?

for ev in child http watch timeout; do
  late=$(echo "$out" | sed -n "s/^loop: $ev late=\(-\{0,1\}[0-9]*\)$/\1/p" | head -1)
  check "$ev arrives within 50 ms of when it was due (late=${late:-never})" \
    "$([ -n "$late" ] && [ "$late" -le 50 ] && echo yes)" "yes"
done

# Mullion's request completes on a worker thread, which must wake the loop.
late=$(echo "$out" | sed -n "s/^loop: mullion-http late=\(-\{0,1\}[0-9]*\)$/\1/p" | head -1)
check "mullion-http arrives within 20 ms of the server's answer (late=${late:-never})" \
  "$([ -n "$late" ] && [ "$late" -le 20 ] && echo yes)" "yes"

# The frame that follows each event comes at most 30 ms after it.
for ev in child http watch timeout mullion-http; do
  lag=$(echo "$out" | sed -n "s/^loop: frame after $ev in \([0-9]*\)$/\1/p" | head -1)
  check "a frame follows $ev within 30 ms (lag=${lag:-never})" \
    "$([ -n "$lag" ] && [ "$lag" -le 30 ] && echo yes)" "yes"
done

# Each event line is followed by a frame before the next event (or the end).
order=$(echo "$out" | awk '
  /^loop: (child|http|watch|timeout|mullion-http) late=/ { if (pending) bad = 1; pending = 1; next }
  /^frame [0-9]+$/ { pending = 0; next }
  /^loop: done$/ { if (pending) bad = 1 }
  END { print (bad || pending) ? "missing" : "each" }')
check "a frame is painted after each event, before the next one" "$order" "each"
check "loop: done is printed" "$(echo "$out" | grep -cx 'loop: done')" "1"
check "exits with a listener open, before the timeout (exit $code)" "$code" "0"
check "nothing on stderr" "$(cat "$tmp/err")" ""

echo "loop: $pass passed, $fail failed"
[ "$fail" -eq 0 ]
