#!/usr/bin/env bash
# SPDX-License-Identifier: MPL-2.0
# Copyright (c) 2026 Cristian Moroaica. This Source Code Form is subject to the
# terms of the Mozilla Public License, v. 2.0. If a copy of the MPL was not
# distributed with this file, You can obtain one at https://mozilla.org/MPL/2.0/.
# A keyed scroll between fixed siblings, driven: a banner inserted above the
# conversation pane after the first frame must take its height from the
# scroll, not from the composer under it. Checks the framebuffer and that the
# composer's button still takes the press, with the list at its top and
# scrolled to its end.
set -uo pipefail
cd "$(dirname "$0")/.."

repo=$(pwd)
test_root=$(mktemp -d /tmp/mullion-reclip.XXXXXX)
trap 'rm -rf -- "$test_root"' EXIT
APP="$repo/out/reclip"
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
    timeout 60 "$APP" 2>/dev/null | tr '\n' ';')
}
px() { magick "$1" -format "%[hex:u.p{$2,$3}]" info: 2>/dev/null | cut -c1-6; }
# A message row is one of two greys; anything else at a probe means the list
# is not what is painted there.
row() { case "$(px "$1" "$2" "$3")" in D0D0D0|F0F0F0) echo list ;; *) px "$1" "$2" "$3" ;; esac; }

# The window is 320x300: a 64px header with the banner toggle at (48,32), a
# 100px sidebar, and the pane beside it -- a 24px thread header, the list,
# and a 68px blue composer whose white send button sits at (148,266); its
# colour is read at (112,254), a corner clear of the label's letters. With
# the banner in, the composer must still end at the window's bottom edge and
# the list must stop at y=232 where it starts.
out=$(drive "shot:$test_root/plain.bmp|click:48,32|shot:$test_root/banner.bmp|click:148,266|click:48,32|shot:$test_root/gone.bmp|click:148,266")
check "the toggle and the send button both take their presses" "$out" "banner on;send;banner off;send;"
check "without the banner: header, list, composer" \
  "$(px "$test_root/plain.bmp" 250 76)/$(row "$test_root/plain.bmp" 250 200)/$(px "$test_root/plain.bmp" 250 240)/$(px "$test_root/plain.bmp" 112 254)" \
  "606060/list/4060DC/FFFFFF"
check "with the banner: it takes its place under the header" \
  "$(px "$test_root/banner.bmp" 250 80)/$(px "$test_root/banner.bmp" 250 108)" "C04040/606060"
check "with the banner: the list still ends where the composer begins" \
  "$(row "$test_root/banner.bmp" 250 231)/$(px "$test_root/banner.bmp" 250 232)/$(px "$test_root/banner.bmp" 250 299)" "list/4060DC/4060DC"
check "with the banner: the send button is still painted" "$(px "$test_root/banner.bmp" 112 254)" "FFFFFF"
check "with the banner gone: the pane has its height back" \
  "$(px "$test_root/gone.bmp" 250 76)/$(row "$test_root/gone.bmp" 250 231)/$(px "$test_root/gone.bmp" 250 232)" "606060/list/4060DC"

# The same with the list scrolled to its end, which is where a conversation
# sits: the banner shortens the viewport and the composer stays put.
out=$(drive "move:250,200|wheel:-3000|click:48,32|shot:$test_root/end.bmp|click:148,266|wheel:-3000|click:48,32|click:148,266")
check "scrolled to the end, the composer still takes the press" "$out" "banner on;send;banner off;send;"
check "scrolled to the end, the list still stops at the composer" \
  "$(row "$test_root/end.bmp" 250 231)/$(px "$test_root/end.bmp" 250 232)/$(px "$test_root/end.bmp" 112 254)" "list/4060DC/FFFFFF"

echo
echo "reclip: $pass passed, $fail failed"
[ "$fail" -eq 0 ]
