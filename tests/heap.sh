#!/usr/bin/env bash
# SPDX-License-Identifier: MPL-2.0
# Copyright (c) 2026 Cristian Moroaica. This Source Code Form is subject to the
# terms of the Mozilla Public License, v. 2.0. If a copy of the MPL was not
# distributed with this file, You can obtain one at https://mozilla.org/MPL/2.0/.
# The live heap stays put under repeated JSON.parse: a tight loop of typed
# parses, then one parse per frame from the app loop with the value read and
# dropped. Measured with heapKb() (what malloc holds), not the page counts,
# which the allocator and the renderer move on their own.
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
field() { echo "$1" | grep "^$2 " | sed -n "s/.* $3 \([0-9]*\).*/\1/p"; }

out=$(SDL_VIDEODRIVER=offscreen MULLION_EXIT_AFTER=6000 timeout 120 ./out/heap 2>/dev/null)
before=$(field "$out" "loop" heap_before)
after=$(field "$out" "loop" heap_after)
h1=$(field "$out" "tick 1000" heap_kb)
h5=$(field "$out" "tick 5000" heap_kb)
check "the run reached 5000 frames" "$([ -n "$h5" ] && echo yes)" "yes"
check "20000 parses in a loop: heap moved under 64 KiB (before $before after $after)" \
  "$([ -n "$after" ] && [ $((after - before)) -lt 64 ] && [ $((after - before)) -gt -64 ] && echo yes)" "yes"
check "4000 frames of parse: heap moved under 64 KiB (at 1000: $h1, at 5000: $h5)" \
  "$([ -n "$h5" ] && [ $((h5 - h1)) -lt 64 ] && [ $((h5 - h1)) -gt -64 ] && echo yes)" "yes"

echo "heap: $pass passed, $fail failed"
[ "$fail" -eq 0 ]
