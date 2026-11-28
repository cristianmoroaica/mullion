#!/usr/bin/env bash
# SPDX-License-Identifier: MPL-2.0
# Copyright (c) 2026 Cristian Moroaica. This Source Code Form is subject to the
# terms of the Mozilla Public License, v. 2.0. If a copy of the MPL was not
# distributed with this file, You can obtain one at https://mozilla.org/MPL/2.0/.
# A scroll view that keeps its first row on screen in place, driven: each row
# logs its number when clicked, so a click on the view's top edge tells which
# row is showing there. The view is 140 px tall over 20 px rows; one wheel
# notch moves three lines of its 15 px text, 45 px.
set -uo pipefail
cd "$(dirname "$0")/.."

APP="$(pwd)/out/anchor"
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
  SDL_VIDEODRIVER=offscreen MULLION_DRIVE="$1" MULLION_EXIT_AFTER=40 \
    timeout 60 "$APP" 2>/dev/null | tr '\n' ';'
}

windowed() {
  SDL_VIDEODRIVER=offscreen ANCHOR_WINDOWED=1 MULLION_DRIVE="$1" MULLION_EXIT_AFTER=40 \
    timeout 60 "$APP" 2>/dev/null | tr '\n' ';'
}

check "the view says where it stands" "$(drive "move:60,60|wheel:-200|click:@info")" \
  "offset 90 viewport 140 content 800 end false;"
check "a row's measured height, and none for a key not laid out" \
  "$(drive "click:@measure|click:@grow|click:@measure")" "h 20 -1;h 40 -1;"
check "rows above the view growing leave the first row in place" \
  "$(drive "move:60,60|wheel:-200|click:60,8|click:@grow|click:60,8")" "row 4;row 4;"
check "at the top, rows growing push the rest down" \
  "$(drive "click:@grow|click:60,8|click:60,50")" "row 0;row 1;"

check "a long list builds only the rows near the view" "$(windowed "click:@built")" "built 14;"
check "rows far down are built once scrolled to" \
  "$(windowed "move:60,60|wheel:-3000|click:60,8|click:60,132|click:@built")" "row 67;row 74;built 22;"
check "a reveal far away shows the rows around it" \
  "$(windowed "click:@reveal|click:60,70|click:60,8|click:60,132")" "row 900;row 897;row 903;"
# Nothing follows the reveal: the script ends and the window idles until it
# is stopped. The last render must still have built the rows around the
# offset the reveal moved to, in a frame the list asked for by itself.
last_render=$(SDL_VIDEODRIVER=offscreen ANCHOR_WINDOWED=1 ANCHOR_LOG=1 MULLION_DRIVE="wait:100|click:@reveal" \
  timeout 3 "$APP" 2>/dev/null | tail -1)
check "the list rebuilds near where a reveal moved it, unasked" "$last_render" "render built 21"

echo
echo "  anchor: $pass passed, $fail failed"
[ "$fail" -eq 0 ]
