#!/usr/bin/env bash
# SPDX-License-Identifier: MPL-2.0
# Copyright (c) 2026 Cristian Moroaica. This Source Code Form is subject to the
# terms of the Mozilla Public License, v. 2.0. If a copy of the MPL was not
# distributed with this file, You can obtain one at https://mozilla.org/MPL/2.0/.
# Disabled buttons, driven: a click, a press, Return and Tab do nothing with
# them, the pointer over one is not a hover (no hand cursor, no hover style),
# and one is drawn at half its colours. The window is described in
# tests/disabled/main.tsx; "off" is at (10,50), "inner" at (10,90).
set -uo pipefail
cd "$(dirname "$0")/.."

dir=$(mktemp -d /tmp/mullion-disabled.XXXXXX)
trap 'rm -rf -- "$dir"' EXIT
APP="$PWD/out/disabled"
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
  (cd "$dir" && SDL_VIDEODRIVER=offscreen MULLION_DRIVE="$1" MULLION_EXIT_AFTER=30 \
    timeout 60 "$APP" 2>/dev/null)
}
px() { magick "$1" -format "%[hex:u.p{$2,$3}]" info: 2>/dev/null | cut -c1-6; }
events() { echo "$1" | grep -v '^frame ' | tr '\n' ';'; }
lastframe() { echo "$1" | grep '^frame ' | tail -1; }
# Whether colour $1 is colour $2 at half strength over $3, within 2 per
# channel for the renderer's rounding.
half() {
  local got=$1 want=$2 under=$3 i g w u e
  for i in 0 2 4; do
    g=$((16#${got:$i:2})); w=$((16#${want:$i:2})); u=$((16#${under:$i:2}))
    e=$(( (w * 128 + u * 127) / 255 ))
    if [ $((g - e)) -gt 2 ] || [ $((e - g)) -gt 2 ]; then echo "no ($got)"; return; fi
  done
  echo yes
}

# ---- clicks
out=$(drive "click:@on|click:@off|click:@inner|click:@last")
check "a click on a disabled button does nothing, nor reaches the row around it" "$(events "$out")" "on;last;"

out=$(drive "click:@save|click:@save|key:13|click:@last")
check "a button disabled once clicked takes no second click or Return" "$(events "$out")" "save;last;"

# ---- hover, press and cursor
out=$(drive "move:@off")
check "the pointer over a disabled button is no hover (no hand cursor)" "$(lastframe "$out")" \
  "frame focus= hover= press= over=0"
out=$(drive "move:@on")
check "the pointer over an enabled one is" "$(lastframe "$out")" "frame focus= hover=on press= over=0"
out=$(drive "down:@off")
check "a press on a disabled button holds nothing and focuses nothing" "$(lastframe "$out")" \
  "frame focus= hover= press= over=0"
out=$(drive "down:@on")
check "a press on an enabled one holds it" "$(lastframe "$out")" "frame focus=on hover=on press=on over=0"

# ---- the keyboard
out=$(drive "key:9|key:9|key:9|key:9|key:9")
check "Tab passes over disabled buttons" "$(echo "$out" | grep '^frame ' | sed 's/^frame focus=//; s/ hover=.*//' | uniq | tr '\n' ';')" \
  ";on;card;save;last;on;"

# ---- the faded look
drive "shot:$dir/plain.bmp|move:@off|shot:$dir/hover.bmp|down:@off|shot:$dir/down.bmp" >/dev/null
check "an enabled button is drawn in its colour" "$(px "$dir/plain.bmp" 14 14)" "2060C0"
check "a disabled button is drawn at half its colour" "$(half "$(px "$dir/plain.bmp" 14 54)" 2060C0 FFFFFF)" "yes"
check "a disabled button inside a row is drawn at half over the row" \
  "$(half "$(px "$dir/plain.bmp" 14 94)" 2060C0 E0E0E0)" "yes"
check "a hovered disabled button keeps its faded colour" "$(px "$dir/hover.bmp" 14 54)" "$(px "$dir/plain.bmp" 14 54)"
check "a pressed disabled button keeps its faded colour" "$(px "$dir/down.bmp" 14 54)" "$(px "$dir/plain.bmp" 14 54)"

echo "disabled: $pass passed, $fail failed"
[ "$fail" -eq 0 ]
