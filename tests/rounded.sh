#!/usr/bin/env bash
# SPDX-License-Identifier: MPL-2.0
# Copyright (c) 2026 Cristian Moroaica. This Source Code Form is subject to the
# terms of the Mozilla Public License, v. 2.0. If a copy of the MPL was not
# distributed with this file, You can obtain one at https://mozilla.org/MPL/2.0/.
# Pictures with a radius keep to their rounded corners. The window is white;
# a circle at (10,10) 80x80, a 120x80 rectangle with radius 16 at (100,10),
# and an 80x80 square with no radius at (230,10), all solid red.
set -uo pipefail
cd "$(dirname "$0")/.."

dir=$(mktemp -d /tmp/mullion-rounded.XXXXXX)
trap 'rm -rf -- "$dir"' EXIT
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

magick -size 64x64 xc:'#ff0000' "$dir/red.png"
SDL_VIDEODRIVER=offscreen MULLION_ROUNDED_PNG="$dir/red.png" \
  MULLION_DRIVE="wait:200|shot:$dir/shot.bmp" MULLION_EXIT_AFTER=10 \
  timeout 60 ./out/rounded >/dev/null 2>&1

check "the circle's middle is the picture" "$(px "$dir/shot.bmp" 50 50)" "FF0000"
check "the circle's corner shows the window" "$(px "$dir/shot.bmp" 13 13)" "FFFFFF"
check "the circle reaches its edge midway" "$(px "$dir/shot.bmp" 11 50)" "FF0000"
check "the rectangle's middle is the picture" "$(px "$dir/shot.bmp" 160 50)" "FF0000"
check "the rectangle's corner shows the window" "$(px "$dir/shot.bmp" 101 11)" "FFFFFF"
check "the rectangle is square past its radius" "$(px "$dir/shot.bmp" 130 11)" "FF0000"
check "a picture without a radius keeps its corner" "$(px "$dir/shot.bmp" 230 10)" "FF0000"
rim=$(magick "$dir/shot.bmp" -format "%[fx:int(255*p{21,21}.g)]" info: 2>/dev/null)
check "the circle's rim is blended, not stepped" "$([ "$rim" -gt 0 ] && [ "$rim" -lt 255 ] && echo blended || echo "g=$rim")" "blended"

echo "rounded: $pass passed, $fail failed"
[ "$fail" -eq 0 ]
