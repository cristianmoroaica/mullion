#!/usr/bin/env bash
# SPDX-License-Identifier: MPL-2.0
# Copyright (c) 2026 Cristian Moroaica. This Source Code Form is subject to the
# terms of the Mozilla Public License, v. 2.0. If a copy of the MPL was not
# distributed with this file, You can obtain one at https://mozilla.org/MPL/2.0/.
# A box's minHeight and minWidth count when its parent is measured, so the
# siblings after the parent start past the minimum and nothing overlaps.
# The layout is described in tests/minheight/main.tsx.
set -uo pipefail
cd "$(dirname "$0")/.."

dir=$(mktemp -d /tmp/mullion-minheight.XXXXXX)
trap 'rm -rf -- "$dir"' EXIT
APP="$PWD/out/minheight"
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
px() { magick "$1" -format "%[hex:u.p{$2,$3}]" info: 2>/dev/null | cut -c1-6; }

(cd "$dir" && SDL_VIDEODRIVER=offscreen MULLION_DRIVE="shot:$dir/a.bmp" MULLION_EXIT_AFTER=10 \
  timeout 60 "$APP" >/dev/null 2>&1)
shot="$dir/a.bmp"

check "a column's minHeight row is red to its minimum (y 30)" "$(px "$shot" 100 30)" "FF0000"
check "a column's minHeight row is red to its minimum (y 59)" "$(px "$shot" 100 59)" "FF0000"
check "the strip after its column starts below the minimum (y 60)" "$(px "$shot" 100 60)" "0000FF"
check "the strip after its column ends 20 lower (y 79)" "$(px "$shot" 100 79)" "0000FF"
check "a minWidth box in a column in a row is its minimum wide (x 59)" "$(px "$shot" 59 90)" "00FF00"
check "the box after its column starts past the minimum (x 60)" "$(px "$shot" 60 90)" "FFFF00"
check "the box after its column ends 20 further (x 79)" "$(px "$shot" 79 90)" "FFFF00"
check "past both boxes is the window (x 100)" "$(px "$shot" 100 90)" "FFFFFF"
check "a start-aligned row's minHeight box is its minimum high (y 149)" "$(px "$shot" 15 149)" "FF00FF"
check "its short neighbour keeps its own height" "$(px "$shot" 45 105)" "00FFFF"
check "below the short neighbour is the window" "$(px "$shot" 45 130)" "FFFFFF"
check "the strip after that row starts below the minimum (y 150)" "$(px "$shot" 100 150)" "000000"
check "the strip after that row ends 20 lower (y 169)" "$(px "$shot" 100 169)" "000000"
check "below everything is the window (y 170)" "$(px "$shot" 100 170)" "FFFFFF"

echo "minheight: $pass passed, $fail failed"
[ "$fail" -eq 0 ]
