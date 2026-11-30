#!/usr/bin/env bash
# SPDX-License-Identifier: MPL-2.0
# Copyright (c) 2026 Cristian Moroaica. This Source Code Form is subject to the
# terms of the Mozilla Public License, v. 2.0. If a copy of the MPL was not
# distributed with this file, You can obtain one at https://mozilla.org/MPL/2.0/.
# Canvases, driven: what a pie, a ring with round caps and a label look like
# in the framebuffer, that a canvas in a scroll view is clipped and moved with
# it, and that pointer and click reports are in the canvas's own coordinates
# wherever it is shown: scrolled, in a modal, in a popover. The window is
# 320x240 and white; the pie (red right half, blue left half, centre 100,100,
# radius 80, split 0.1 rad off vertical) fills a 200x200 canvas at the top
# left; the ring (green, radius 30, 12 wide, from the top clockwise to the
# left) is in a 100x100 canvas 150 px down a 120x100 scroll view at (200,0).
set -uo pipefail
cd "$(dirname "$0")/.."

dir=$(mktemp -d /tmp/mullion-canvas.XXXXXX)
trap 'rm -rf -- "$dir"' EXIT
APP="$PWD/out/canvas"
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
  (cd "$dir" && SDL_VIDEODRIVER=offscreen MULLION_DRIVE="$1" MULLION_EXIT_AFTER=40 \
    timeout 60 "$APP" 2>/dev/null)
}
px() { magick "$1" -format "%[hex:u.p{$2,$3}]" info: 2>/dev/null | cut -c1-6; }
# The box of pixels of exactly one colour, as "WxH+X+Y".
boxof() { magick "$1" -fill black +opaque "$2" -fill white -opaque "$2" -format "%@" info: 2>/dev/null; }
events() { echo "$1" | grep "$2" | tr '\n' ';'; }
neither() { [ "$1" != "FF0000" ] && [ "$1" != "0000FF" ] && echo yes || echo "no ($1)"; }

# ---- what the canvases paint
out=$(drive "shot:$dir/pie.bmp|move:250,50|wheel:-300|shot:$dir/ring.bmp")
check "the pie's right wedge is red" "$(px "$dir/pie.bmp" 130 100)" "FF0000"
check "the pie's left wedge is blue" "$(px "$dir/pie.bmp" 70 100)" "0000FF"
# The split leans 0.1 rad clockwise off vertical, so on row 75 it crosses
# x = 102.46, through the middle of pixel 102: that pixel is a blend of both.
check "on the wedge boundary at (102,75) is neither pure wedge" "$(neither "$(px "$dir/pie.bmp" 102 75)")" "yes"
check "outside the pie is the window" "$(px "$dir/pie.bmp" 195 100)" "FFFFFF"
# Along row 60 the red rim goes from red to white through a blend: the edge
# is antialiased, not stepped.
blend=no
for x in $(seq 150 190); do
  c=$(px "$dir/pie.bmp" "$x" 60)
  if [ "$c" != "FFFFFF" ] && [ "$c" != "FF0000" ] && [ "${c:0:2}" = "FF" ]; then blend=yes; break; fi
done
check "the pie's rim is antialiased" "$blend" "yes"
green=$(magick "$dir/pie.bmp" -crop 60x24+70+88 +repage -format "%[fx:maxima.g>0.5]" info: 2>/dev/null)
check "the label is drawn in the middle of the pie" "$green" "1"

check "scrolled canvas: the ring's right side is green" "$(px "$dir/ring.bmp" 280 65)" "00A000"
check "scrolled canvas: the ring's bottom, last row in the view, is green" "$(px "$dir/ring.bmp" 250 99)" "00A000"
check "scrolled canvas: the ring past the scroll view's box is not drawn" "$(px "$dir/ring.bmp" 250 100)" "FFFFFF"
check "scrolled canvas: the arc leaves its top-left quarter open" "$(px "$dir/ring.bmp" 229 44)" "FFFFFF"
check "scrolled canvas: the start has a round cap" "$(px "$dir/ring.bmp" 246 35)" "00A000"

# ---- pointer reports, in the canvas's coordinates
out=$(drive "move:130,100|move:131,101|move:100,220|move:110,220|move:130,100|leave|leave")
check "pointer over, off, back and out of the window" "$(events "$out" pointer)" \
  "pie pointer 130 100 true;pie pointer 131 101 true;pie pointer 131 101 false;pie pointer 130 100 true;pie pointer 130 100 false;"
# The wheel scrolls the ring under a pointer that has not moved, which is a
# move over it all the same.
out=$(drive "move:250,50|wheel:-300|move:130,100|move:260,40|click:260,40")
check "from one canvas to another, the scrolled one in its own coordinates" "$(events "$out" "pointer\|click")" \
  "ring pointer 50 35 true;ring pointer 50 35 false;pie pointer 130 100 true;pie pointer 130 100 false;ring pointer 60 25 true;ring click 60 25;"
out=$(drive "click:130,100|click:60,150")
check "a click on the pie" "$(events "$out" click)" "pie click 130 100;pie click 60 150;"

# ---- a canvas in a scrolled modal and in a popover
drive "click:@open-modal|move:@mlist|wheel:-100|shot:$dir/modal.bmp" >/dev/null
box=$(boxof "$dir/modal.bmp" "#ff00ff")
check "the modal's canvas is shown whole" "${box%%+*}" "50x50"
mx=$(echo "$box" | cut -d+ -f2); my=$(echo "$box" | cut -d+ -f3)
out=$(drive "click:@open-modal|move:@mlist|wheel:-100|move:$((mx + 3)),$((my + 4))|click:$((mx + 7)),$((my + 11))")
check "a scrolled canvas in a modal reports its own coordinates" "$(events "$out" "modal pointer 3 \|modal click")" \
  "modal pointer 3 4 true;modal click 7 11;"

drive "click:@open-pop|shot:$dir/menu.bmp" >/dev/null
box=$(boxof "$dir/menu.bmp" "#00ffff")
check "the popover's canvas is shown whole" "${box%%+*}" "40x30"
mx=$(echo "$box" | cut -d+ -f2); my=$(echo "$box" | cut -d+ -f3)
out=$(drive "click:@open-pop|click:$((mx + 5)),$((my + 6))")
check "a canvas in a popover reports its own coordinates" "$(events "$out" "menu click")" "menu click 5 6;"

# ---- a canvas animating every frame holds its memory
# Frames 4000 to 8000: well past the runtime's warm-up, which grows the heap
# in steps until about frame 3000 with or without a canvas.
out=$(cd "$dir" && SDL_VIDEODRIVER=offscreen MULLION_CANVAS_SPIN=1 MULLION_EXIT_AFTER=8100 timeout 240 "$APP" 2>/dev/null)
h1=$(echo "$out" | sed -n 's/^spin 4000 heap_kb \([0-9]*\).*/\1/p')
h2=$(echo "$out" | sed -n 's/^spin 8000 heap_kb \([0-9]*\).*/\1/p')
check "4000 frames of a turning pie: heap moved under 64 KiB (at 4000: $h1, at 8000: $h2)" \
  "$([ -n "$h2" ] && [ -n "$h1" ] && [ $((h2 - h1)) -lt 64 ] && [ $((h2 - h1)) -gt -64 ] && echo yes)" "yes"

echo "canvas: $pass passed, $fail failed"
[ "$fail" -eq 0 ]
