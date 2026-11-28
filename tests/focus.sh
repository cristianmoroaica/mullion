#!/usr/bin/env bash
# SPDX-License-Identifier: MPL-2.0
# Copyright (c) 2026 Cristian Moroaica. This Source Code Form is subject to the
# terms of the Mozilla Public License, v. 2.0. If a copy of the MPL was not
# distributed with this file, You can obtain one at https://mozilla.org/MPL/2.0/.
# Window focus, driven: two windows under the offscreen driver, focus pushed
# through the real event path with the `focus` and `blur` drive verbs.
set -uo pipefail
cd "$(dirname "$0")/.."

repo=$(pwd)
test_root=$(mktemp -d /tmp/mullion-focus.XXXXXX)
trap 'rm -rf -- "$test_root"' EXIT
APP="$repo/out/focus"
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
  (cd "$test_root" && SDL_VIDEODRIVER=offscreen MULLION_DRIVE="$1" MULLION_EXIT_AFTER=30 \
    timeout 60 "$APP" 2>/dev/null)
}

# SDL gives a headless window the keyboard as it is created, so each window
# reports focused when asked at that moment: the value is what the window
# system said, not a default (Win.focused starts false). Opening the second
# window takes it from the first, and SDL's own focus-lost event for the first
# is the first thing the loop delivers, before any drive verb runs.
out=$(drive "blur:2|blur|click:60,28|type:go|focus|focus|blur|focus:2|blur:2|focus|shot:$test_root/focused.bmp|blur|shot:$test_root/blurred.bmp")
check "initial state comes from the window system" "$(echo "$out" | sed -n 1p)" "initial main=true second=true any=true"
check "the window system's own focus-lost is heard" "$(echo "$out" | sed -n 2p)" "change main false any=true"
check "one-shot listener heard it once" "$(echo "$out" | grep -c '^once ')" "1"
check "one-shot listener heard the first change" "$(echo "$out" | sed -n 3p)" "once main false"
check "blur by window index" "$(echo "$out" | sed -n 4p)" "change second false any=false"
# After the marker both windows are blurred, whatever they started as.
rest=$(echo "$out" | sed -n '/^input go$/,$p' | tail -n +2)
check "main gains focus" "$(echo "$rest" | sed -n 1p)" "change main true any=true"
check "focus on the focused window is not a change" "$(echo "$rest" | sed -n 2p)" "change main false any=false"
check "second window gains focus, taking it from main" "$(echo "$rest" | sed -n 3p)" "change second true any=true"
check "second window loses focus" "$(echo "$rest" | sed -n 4p)" "change second false any=false"
check "main again" "$(echo "$rest" | sed -n 5p)" "change main true any=true"
check "main away again" "$(echo "$rest" | sed -n 6p)" "change main false any=false"
check "no other output" "$(echo "$rest" | wc -l)" "6"

# Gaining focus takes it from the window that had it, one event each.
out=$(drive "blur:2|blur|click:60,28|type:go|focus|focus:2")
rest=$(echo "$out" | sed -n '/^input go$/,$p' | tail -n +2)
check "focus moves between windows" "$(echo "$rest" | tr '\n' ';')" "change main true any=true;change main false any=false;change second true any=true;"

# The frame shows the state: the box is blue with focus, grey without.
px() { magick "$1" -format '%[hex:u.p{4,4}]' info: 2>/dev/null | cut -c1-6; }
check "focused frame is drawn" "$(px "$test_root/focused.bmp")" "204080"
check "blurred frame is drawn" "$(px "$test_root/blurred.bmp")" "C0C0C0"

# Control focus is the window's own business: the field keeps the caret while
# the window is in the background, and keys still reach it.
out=$(drive "click:60,28|type:ab|blur|type:cd|focus|type:e")
check "field keeps focus across a window blur" "$(echo "$out" | grep '^input ' | tail -1)" "input abcde"

echo "focus: $pass passed, $fail failed"
[ "$fail" -eq 0 ]
