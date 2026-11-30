#!/usr/bin/env bash
# SPDX-License-Identifier: MPL-2.0
# Copyright (c) 2026 Cristian Moroaica. This Source Code Form is subject to the
# terms of the Mozilla Public License, v. 2.0. If a copy of the MPL was not
# distributed with this file, You can obtain one at https://mozilla.org/MPL/2.0/.
# Text that does not wrap, painted: a narrow button stays one line high, a
# line too long for its box ends in an ellipsis (a rich text's as well) or is
# clipped at the box's edge, a line that fits is drawn whole, Romanian letters
# and the euro sign are cut whole, and a box too narrow for the ellipsis shows
# nothing. The window is described in tests/ellipsis/main.tsx.
set -uo pipefail
cd "$(dirname "$0")/.."

dir=$(mktemp -d /tmp/mullion-ellipsis.XXXXXX)
trap 'rm -rf -- "$dir"' EXIT
APP="$PWD/out/ellipsis"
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
# Dark pixels in a region of the shot, given as WxH+X+Y.
ink() {
  magick "$shot" -crop "$1" +repage -colorspace gray -threshold 50% -negate \
    -format "%[fx:round(mean*w*h)]" info: 2>/dev/null
}
# Light pixels (the white label on its blue button) in a region.
light() {
  magick "$shot" -crop "$1" +repage -colorspace gray -threshold 80% \
    -format "%[fx:round(mean*w*h)]" info: 2>/dev/null
}
# The right edge of the ink in a region, from the region's left.
right() {
  local g
  g=$(magick "$shot" -crop "$1" +repage -fuzz 40% -trim -format "%@" info: 2>/dev/null)
  local w=${g%%x*} rest=${g#*+}
  echo $((w + ${rest%%+*}))
}
# Pixels that differ between two regions of the shot.
differ() {
  magick "$shot" -crop "$1" +repage "$dir/a.png"
  magick "$shot" -crop "$2" +repage "$dir/b.png"
  magick compare -metric AE "$dir/a.png" "$dir/b.png" null: 2>&1 | cut -d' ' -f1
}

shot="$dir/shot.bmp"
(cd "$dir" && SDL_VIDEODRIVER=offscreen MULLION_DRIVE="shot:$shot" MULLION_EXIT_AFTER=30 \
  timeout 60 "$APP" >/dev/null 2>&1)

# ---- a button that does not wrap, in a box narrower than its label
check "a narrow button that does not wrap is painted" "$(px "$shot" 5 10)" "2060C0"
check "and is one line high" "$(px "$shot" 5 40)" "FFFFFF"
check "the same button wrapping is taller" "$(px "$shot" 65 40)" "2060C0"
check "the label is drawn" "$([ "$(light "28x17+6+4")" -gt 20 ] && echo yes || echo no)" "yes"
check "and stops at the button's content edge" "$(light "6x25+34+0")" "0"

# ---- ellipsis and clip ("WWWWWWWWWWWW" is about 170 wide, its box 100)
top=$(right "110x7+0+84")
base=$(right "110x2+0+92")
check "an ellipsis ends the cut line: its dots reach past the letters' tops" \
  "$([ "$base" -gt $((top + 4)) ] && echo yes || echo "no (tops to $top, baseline to $base)")" "yes"
check "the cut line and its ellipsis stay inside the box" "$([ "$base" -le 100 ] && echo yes || echo "no ($base)")" "yes"
check "a clipped line runs to the box's edge" "$(right "110x7+0+104")" "100"
check "and not a pixel past it" "$(ink "140x40+100+80")" "0"
# A rich text draws in runs, so its pixels are not the plain line's exactly.
rtop=$(right "110x7+0+224")
rbase=$(right "110x2+0+232")
check "a rich text that does not wrap ends in an ellipsis inside its box too" \
  "$([ "$rbase" -gt $((rtop + 4)) ] && [ "$rbase" -le 100 ] && echo yes || echo "no (tops to $rtop, baseline to $rbase)")" "yes"
check "the ellipsis and the clipped line differ" "$([ "$(differ "100x20+0+80" "100x20+0+100")" != 0 ] && echo yes || echo no)" "yes"

# ---- a line that fits is drawn whole, with no ellipsis
check "a line that fits is the same with or without ellipsis" "$(differ "100x20+0+120" "100x20+0+140")" "0"

# ---- Romanian text and the euro sign are cut at a whole character
check "multi-byte text is drawn as its cut with an ellipsis" "$(differ "200x20+0+160" "200x20+0+180")" "0"
check "and it was cut at all" "$([ "$(ink "200x20+0+160")" -gt 20 ] && echo yes || echo no)" "yes"

# ---- not even the ellipsis fits
check "a box too narrow for the ellipsis shows nothing" "$(ink "6x20+0+200")" "0"

echo "ellipsis: $pass passed, $fail failed"
[ "$fail" -eq 0 ]
