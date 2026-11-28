#!/usr/bin/env bash
# SPDX-License-Identifier: MPL-2.0
# Copyright (c) 2026 Cristian Moroaica. This Source Code Form is subject to the
# terms of the Mozilla Public License, v. 2.0. If a copy of the MPL was not
# distributed with this file, You can obtain one at https://mozilla.org/MPL/2.0/.
# Rich text, driven: span clicks on left- and right-aligned wrapped text, the
# hover key over a link, what the pointer is over, selection by drag, span colours and the secondary
# button reaching the nearest handler.
set -uo pipefail
cd "$(dirname "$0")/.."

repo=$(pwd)
test_root=$(mktemp -d /tmp/mullion-richtext.XXXXXX)
trap 'rm -rf -- "$test_root"' EXIT
APP="$repo/out/richtext"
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
  (cd "$test_root" && SDL_VIDEODRIVER=offscreen MULLION_DRIVE="$1" MULLION_EXIT_AFTER=20 \
    timeout 60 "$APP" 2>/dev/null)
}
events() { echo "$1" | grep -v -e '^frame ' -e '^over ' | tr '\n' ';'; }
lastframe() { echo "$1" | grep '^frame ' | tail -1; }
# Mean of one channel over a rectangle, 0..255.
mean() { magick "$1" -crop "$2" +repage -format "%[fx:round(255*mean.$3)]" info: 2>/dev/null; }

# The window is 320x240. Row at y 10..40; the left text (200 wide, 18px
# lines) from y 50: "go", the link over two lines, "now", "@Mara ok". The
# right-aligned text, 300 wide, ends its link at x 310 on y ~133..151.

out=$(drive "click:60,78|click:15,58|click:175,96|click:250,141|click:125,141|click:50,141")
check "a press on a link reaches its span; beside it, nothing" "$(events "$out")" "span left 0;span right 0;"

out=$(drive "move:60,78|resize:320,240|move:15,58|resize:320,240")
check "hovering a link names the span, off it the hover clears" \
  "$(echo "$out" | grep '^frame ' | sed 's/.*hover=//' | uniq | tr '\n' ';')" ";left#0;;"

out=$(drive "move:100,25|resize:320,240|move:30,58|resize:320,240|move:60,78|resize:320,240|move:200,225|resize:320,240")
# The first frames come before any move, with the pointer at 0,0: on the root only.
check "hovering names every keyed node under the pointer, not just what is clickable" \
  "$(echo "$out" | grep '^over ' | sed 's/^over //' | uniq | tr '\n' ';')" ";+root;row+root;left+root;+root;"

out=$(drive "rclick:100,25|rclick:30,58|rclick:250,141|rclick:200,220")
check "the secondary button reaches the nearest handler only" "$(events "$out")" "context row;context left;"

out=$(drive "drag:11,58,175,96|resize:320,240")
check "a drag selects from the first character to the middle of "now"" \
  "$(lastframe "$out" | sed 's/ hover=.*//')" "frame focus=left sel=0-52"
out=$(drive "drag:60,78,200,78|resize:320,240")
check "a drag that starts on a link is a selection, not a click" "$(events "$out")" ""

out=$(drive "drag:11,58,30,58|shot:$test_root/sel.bmp")
check "the selection is painted under the text" \
  "$([ "$(mean "$test_root/sel.bmp" 19x14+10+52 b)" -gt $(( $(mean "$test_root/sel.bmp" 19x14+10+52 r) + 30 )) ] && echo blue)" "blue"
out=$(drive "shot:$test_root/plain.bmp")
check "the mention has its background, the link its colour" \
  "$([ "$(mean "$test_root/plain.bmp" 50x16+10+105 r)" -gt $(( $(mean "$test_root/plain.bmp" 50x16+10+105 b) + 40 )) ] && echo red)/$([ "$(mean "$test_root/plain.bmp" 140x14+10+72 b)" -gt $(( $(mean "$test_root/plain.bmp" 140x14+10+72 r) + 20 )) ] && echo blue)" "red/blue"

echo "richtext: $pass passed, $fail failed"
[ "$fail" -eq 0 ]
