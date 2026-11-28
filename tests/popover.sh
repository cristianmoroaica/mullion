#!/usr/bin/env bash
# SPDX-License-Identifier: MPL-2.0
# Copyright (c) 2026 Cristian Moroaica. This Source Code Form is subject to the
# terms of the Mozilla Public License, v. 2.0. If a copy of the MPL was not
# distributed with this file, You can obtain one at https://mozilla.org/MPL/2.0/.
# Anchored popovers, driven: an overflow menu on the rows of a scrolled list
# and from each corner of the window. Checks placement in the framebuffer,
# routing of presses, dismissal, focus and the keyboard.
set -uo pipefail
cd "$(dirname "$0")/.."

repo=$(pwd)
test_root=$(mktemp -d /tmp/mullion-popover.XXXXXX)
trap 'rm -rf -- "$test_root"' EXIT
APP="$repo/out/popover"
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
px() { magick "$1" -format "%[hex:u.p{$2,$3}]" info: 2>/dev/null | cut -c1-6; }
events() { echo "$1" | grep -v '^frame ' | tr '\n' ';'; }
# The loop keeps painting once the script is drained, so a steady state
# repeats: consecutive identical frames are folded into one.
frames() { echo "$1" | grep '^frame ' | sed 's/^frame focus=//; s/ open=.*//' | uniq | tr '\n' ';'; }
lastframe() { echo "$1" | grep '^frame ' | tail -1; }

# The window is 320x240: a 40px bar of triggers top and bottom, a 160px list
# of 40px rows between them. The menu is 100x72, blue; it lines up its end
# with the trigger's and prefers the side the trigger asks for.
DOWN=1073741905
UP=1073741906

# A menu near each corner stays inside the window: at the top the preferred
# side (above) has no room so it opens below; at the bottom, above; at the left
# it is shifted right to the window's edge.
out=$(drive "click:30,20|shot:$test_root/tl.bmp|key:27|click:290,20|shot:$test_root/tr.bmp|key:27|click:30,220|shot:$test_root/bl.bmp|key:27|click:290,220|shot:$test_root/br.bmp|key:27")
check "corner menus open and close" "$(events "$out")" "open tl;dismiss tl;open tr;dismiss tr;open bl;dismiss bl;open br;dismiss br;"
check "top-left: flipped below, shifted to the left edge" "$(px "$test_root/tl.bmp" 90 76)/$(px "$test_root/tl.bmp" 50 36)/$(px "$test_root/tl.bmp" 90 116)" "4060DC/202020/F0F0F0"
check "top-right: flipped below, end-aligned" "$(px "$test_root/tr.bmp" 310 76)/$(px "$test_root/tr.bmp" 215 76)" "4060DC/D0D0D0"
check "bottom-left: flipped above" "$(px "$test_root/bl.bmp" 90 160)/$(px "$test_root/bl.bmp" 50 204)" "4060DC/202020"
check "bottom-right: flipped above, end-aligned" "$(px "$test_root/br.bmp" 310 160)/$(px "$test_root/br.bmp" 270 124)" "4060DC/D0D0D0"

# A press lands on the menu, not on the row it covers; once the menu is gone
# the same press reaches the row. A press beside the menu closes it and is
# not also a click on what was pressed.
out=$(drive "click:30,20|click:10,60|click:10,60|click:30,20|click:200,60|resize:320,240|key:27")
check "presses route to the menu first, then outside closes it" "$(events "$out")" "open tl;pick reply tl;row 0;open tl;dismiss tl;"
check "a later escape has nothing to close and only clears focus" "$(lastframe "$out")" "frame focus= open="
out=$(drive "click:30,20|click:200,60|resize:320,240")
check "outside press restores focus to the trigger" "$(lastframe "$out")" "frame focus=tl open="

# Escape closes it once, and hands the keyboard back to the trigger; a second
# Escape has nothing to close.
out=$(drive "click:30,20|key:27|resize:320,240|key:27|resize:320,240")
check "escape closes exactly once" "$(events "$out")" "open tl;dismiss tl;"
check "escape restores focus to the trigger" "$(frames "$out")" ";tl;m-reply;tl;;"

# The first item takes the keyboard when the menu opens. Down, Up, Tab and
# Shift-Tab move through the items and wrap; Return picks the focused one,
# after which the trigger has the keyboard again.
out=$(drive "click:30,20|resize:320,240|key:$DOWN|key:$DOWN|key:$DOWN|key:9|keymod:9,3|key:$UP|key:13|resize:320,240")
check "keyboard walks the items and return picks" "$(events "$out")" "open tl;pick edit tl;"
check "focus through the items" "$(frames "$out")" ";tl;m-reply;m-remove;m-edit;m-reply;m-remove;m-reply;m-edit;tl;"

# A row's menu opens without moving the rows around it or the list.
out=$(drive "click:300,60|shot:$test_root/row0.bmp")
check "row menu opens" "$(events "$out")" "open more-0;"
check "the rows keep their places under the menu" "$(px "$test_root/row0.bmp" 5 76)/$(px "$test_root/row0.bmp" 5 84)/$(px "$test_root/row0.bmp" 285 45)" "D0D0D0/F0F0F0/808080"
check "the menu is below the trigger, over the list" "$(px "$test_root/row0.bmp" 310 100)/$(px "$test_root/row0.bmp" 270 76)" "4060DC/D0D0D0"

# Scrolling the list moves the menu with its trigger, and once the trigger
# has scrolled out of sight the menu is closed.
out=$(drive "click:300,140|shot:$test_root/r2a.bmp|move:100,140|wheel:-100|shot:$test_root/r2b.bmp|wheel:-100|resize:320,240|wheel:-100|resize:320,240")
check "the menu follows its trigger while it scrolls" "$(px "$test_root/r2a.bmp" 225 230)/$(px "$test_root/r2b.bmp" 223 120)/$(px "$test_root/r2b.bmp" 225 230)" "4060DC/4060DC/FFFFFF"
check "the menu closes once its trigger scrolls away" "$(events "$out")" "open more-2;dismiss more-2;"
check "focus goes back to the scrolled-away trigger" "$(lastframe "$out")" "frame focus=more-2 open="

# Taking away the button the menu is anchored to closes the menu.
out=$(drive "click:300,60|click:250,110|resize:320,240")
check "removing the trigger closes the menu" "$(events "$out")" "open more-0;remove more-0;dismiss more-0;"
check "nothing to focus once the trigger is gone" "$(lastframe "$out")" "frame focus= open="

# A resize places the menu again: with the window too short for either side
# it is clamped to the bottom edge.
out=$(drive "click:290,20|resize:320,100|shot:$test_root/rs.bmp")
check "resize repositions the menu" "$(px "$test_root/rs.bmp" 310 90)/$(px "$test_root/rs.bmp" 310 20)" "4060DC/202020"

echo "popover: $pass passed, $fail failed"
[ "$fail" -eq 0 ]
