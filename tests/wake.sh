#!/usr/bin/env bash
# SPDX-License-Identifier: MPL-2.0
# Copyright (c) 2026 Cristian Moroaica. This Source Code Form is subject to the
# terms of the Mozilla Public License, v. 2.0. If a copy of the MPL was not
# distributed with this file, You can obtain one at https://mozilla.org/MPL/2.0/.
# The waker wakes scriptc's loop from a native thread: one wake() is delivered
# promptly, an armed waker with nothing to report stays quiet, and once the
# waker is stopped and released the process ends on its own.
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

out=$(SDL_VIDEODRIVER=offscreen timeout 5 ./out/wake 2>/dev/null)
code=$?
ms=$(echo "$out" | sed -n 's/^wake: delivered after \([0-9]*\)$/\1/p')
check "offscreen: the waker watches only its eventfd" "$(echo "$out" | grep -x 'wake: mode 0')" "wake: mode 0"
check "wake() is delivered within 40 ms of arming (took ${ms:-none})" \
  "$([ -n "$ms" ] && [ "$ms" -le 40 ] && echo yes)" "yes"
check "an armed waker with nothing to report stays quiet for 100 ms" \
  "$(echo "$out" | grep -x 'wake: no spurious delivery')" "wake: no spurious delivery"
check "stopped and released, the process ends by itself within 5 s (exit $code)" \
  "$(echo "$out" | grep -x 'wake: stopped')|$code" "wake: stopped|0"

echo "wake: $pass passed, $fail failed"
[ "$fail" -eq 0 ]
