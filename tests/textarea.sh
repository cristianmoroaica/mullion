#!/usr/bin/env bash
# SPDX-License-Identifier: MPL-2.0
# Copyright (c) 2026 Cristian Moroaica. This Source Code Form is subject to the
# terms of the Mozilla Public License, v. 2.0. If a copy of the MPL was not
# distributed with this file, You can obtain one at https://mozilla.org/MPL/2.0/.
# A multi-line field, driven: Shift+Return starts a line and Return submits,
# the caret moves by line with the arrows, Home, End and a click, and the
# field grows with its text up to its maxLines and no further.
set -uo pipefail
cd "$(dirname "$0")/.."

APP="$(pwd)/out/textarea"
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
    timeout 60 "$APP" 2>/dev/null
}

UP=1073741906
DOWN=1073741905
HOME_KEY=1073741898
END_KEY=1073741901
LONG="one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen"

check "Shift+Return starts a line, Return submits" \
  "$(drive "click:@draft|type:a|keymod:13,1|type:b|key:13")" "submit a|b"
check "keys typed between two frames all land" \
  "$(drive "click:@draft|burst:abcdef|key:13")" "submit abcdef"
check "a key typed after a burst lands after it" \
  "$(drive "click:@draft|burst:abc|type:d|key:13")" "submit abcd"
check "Up goes to the line above" \
  "$(drive "click:@draft|type:abc|keymod:13,1|key:$UP|type:X|key:13")" "submit Xabc|"
check "Down goes to the line below" \
  "$(drive "click:@draft|type:abc|keymod:13,1|key:$UP|key:$DOWN|type:Y|key:13")" "submit abc|Y"
check "Home stops at the start of the caret's line" \
  "$(drive "click:@draft|type:ab|keymod:13,1|type:cd|key:$HOME_KEY|type:X|key:13")" "submit ab|Xcd"
check "End stops at the end of the caret's line" \
  "$(drive "click:@draft|type:ab|keymod:13,1|type:cd|key:$UP|key:$HOME_KEY|key:$END_KEY|type:X|key:13")" \
  "submit abX|cd"
check "typing after the text wrapped keeps every character" \
  "$(drive "click:@draft|type:$LONG|type:Z|key:13")" "submit ${LONG}Z"
check "End on a wrapped line stays inside the text" \
  "$(drive "click:@draft|type:$LONG|key:$UP|key:$END_KEY|type:Q|key:13" | tr -d 'Q' )" "submit $LONG"
# The second line starts 6 + one line height below the field's top (y 10).
check "a click picks the line under it" \
  "$(drive "click:@draft|type:ab|keymod:13,1|type:cd|click:12,42|type:X|key:13")" "submit ab|Xcd"

dir=$(mktemp -d /tmp/mullion-textarea.XXXXXX)
trap 'rm -rf -- "$dir"' EXIT
SDL_VIDEODRIVER=offscreen MULLION_EXIT_AFTER=30 \
  MULLION_DRIVE="wait:50|shot:$dir/0.bmp|click:@draft|type:one|shot:$dir/1.bmp|keymod:13,1|type:two|shot:$dir/2.bmp|keymod:13,1|type:three|shot:$dir/3.bmp|keymod:13,1|type:four|keymod:13,1|type:five|shot:$dir/5.bmp|keymod:97,192|type:$LONG|shot:$dir/wrapped.bmp" \
  timeout 60 "$APP" > /dev/null 2>&1
heights=""
for name in 0 1 2 3 5 wrapped; do
  # Rows of the shot whose pixel just inside the field's left edge is its green.
  rows=$(magick "$dir/$name.bmp" -crop '1x0+11+0' +repage -depth 8 txt:- | grep -ci '#00FF00')
  heights="$heights $rows"
done
read -r h0 h1 h2 h3 h5 hw <<<"$heights"
echo "  field heights: empty=$h0 one=$h1 two=$h2 three=$h3 five=$h5 wrapped=$hw"
check "the field is there to measure" "$((h1 > 20))" "1"
check "a long placeholder does not make the field taller" "$h0" "$h1"
check "a second line makes the field one line taller" "$((h2 > h1))" "1"
check "each line adds the same height" "$((h3 - h2))" "$((h2 - h1))"
check "the field stops growing at maxLines" "$h5" "$h3"
check "text too wide for the field wraps and fills it" "$hw" "$h3"

echo "  textarea: $pass passed, $fail failed"
[ "$fail" -eq 0 ]
