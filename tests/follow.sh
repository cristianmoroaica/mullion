#!/usr/bin/env bash
# SPDX-License-Identifier: MPL-2.0
# Copyright (c) 2026 Cristian Moroaica. This Source Code Form is subject to the
# terms of the Mozilla Public License, v. 2.0. If a copy of the MPL was not
# distributed with this file, You can obtain one at https://mozilla.org/MPL/2.0/.
# A scroll view that follows its end, driven: each row logs its number when
# clicked, so a click on the view's bottom edge tells which row is showing
# there. The view is 140 px tall (100 after the resize) over 20 px rows.
set -uo pipefail
cd "$(dirname "$0")/.."

APP="$(pwd)/out/follow"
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

drive() {
  SDL_VIDEODRIVER=offscreen MULLION_DRIVE="$1" MULLION_EXIT_AFTER=30 \
    timeout 60 "$APP" 2>/dev/null | tr '\n' ';'
}

check "the view opens at its end" "$(drive "click:60,132")" "row 19;"
check "the first row is above the view" "$(drive "click:60,8")" "row 13;"
check "a row added at the end is followed" "$(drive "click:@add|click:60,132")" "row 20;"
check "several rows added are followed" \
  "$(drive "click:@add|click:@add|click:@add|click:60,132")" "row 22;"
check "a smaller view still shows the end" "$(drive "resize:200,160|click:60,92")" "row 19;"

# One wheel notch up moves 60 px: the view is no longer at its end and stays
# where the user put it.
check "after scrolling up, a new row does not move the view" \
  "$(drive "move:60,60|wheel:100|click:60,132|click:@add|click:60,132")" "row 16;row 16;"
check "scrolling back to the end follows again" \
  "$(drive "move:60,60|wheel:100|wheel:-100|click:@add|click:60,132")" "row 20;"
check "scrollToEnd returns to the end from anywhere" \
  "$(drive "move:60,60|wheel:100|click:@add|click:@end|click:60,132")" "row 20;"

echo
echo "  follow: $pass passed, $fail failed"
[ "$fail" -eq 0 ]
