#!/usr/bin/env bash
# SPDX-License-Identifier: MPL-2.0
# Copyright (c) 2026 Cristian Moroaica. This Source Code Form is subject to the
# terms of the Mozilla Public License, v. 2.0. If a copy of the MPL was not
# distributed with this file, You can obtain one at https://mozilla.org/MPL/2.0/.
# A modal, driven: a confirm dialog over a background button, with a menu
# inside it. Checks the scrim in the framebuffer, that presses, hover and keys
# outside the dialog are blocked, Escape, Tab containment and where focus goes
# when it closes.
set -uo pipefail
cd "$(dirname "$0")/.."

repo=$(pwd)
test_root=$(mktemp -d /tmp/mullion-modal.XXXXXX)
trap 'rm -rf -- "$test_root"' EXIT
APP="$repo/out/modal"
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

# The window is 320x240 and white: a 40px background button on top, the
# "ask" button below it. The dialog is 160 wide, blue, three 24px buttons in
# 8px of padding: 160x88, centred at (80,76). Its scrim is the default,
# #00000080, which over white is a mid grey.
out=$(drive "click:@ask|shot:$test_root/open.bmp")
check "ask opens the dialog" "$(events "$out")" "open;"
check "the scrim dims the window, over the white and the buttons" \
  "$(px "$test_root/open.bmp" 300 200)/$(px "$test_root/open.bmp" 300 20)" "7F7F7F/686868"
check "the dialog is centred, in its own colour, above the scrim" \
  "$(px "$test_root/open.bmp" 82 78)/$(px "$test_root/open.bmp" 237 161)/$(px "$test_root/open.bmp" 78 90)/$(px "$test_root/open.bmp" 82 166)" \
  "2050A0/2050A0/7F7F7F/7F7F7F"

# A press on the dimmed window closes the dialog and is not also a click on
# what was under it; once it is closed the same press reaches the button.
out=$(drive "click:@ask|click:@bg|resize:320,240|click:@bg")
check "a press outside dismisses and reaches nothing else" "$(events "$out")" "open;dismiss;bg;"

# A press inside the dialog reaches its buttons.
out=$(drive "click:@ask|click:@yes|resize:320,240")
check "a press inside reaches the dialog's buttons" "$(events "$out")" "open;yes;"
check "focus goes back to ask after an answer" "$(lastframe "$out")" "frame focus=ask open=0 hover=0"

# The pointer over the window outside the dialog hovers nothing there.
out=$(drive "move:@bg|resize:320,240|click:@ask|move:@bg|resize:320,240")
check "no hover outside the dialog" "$(lastframe "$out")" "frame focus=no open=1 hover=0"

# Escape dismisses the dialog once.
out=$(drive "click:@ask|key:27|resize:320,240|key:27|resize:320,240")
check "escape dismisses exactly once" "$(events "$out")" "open;dismiss;"

# The first answer takes the keyboard when the dialog opens; Tab and
# Shift-Tab stay inside it and wrap; Return answers.
out=$(drive "click:@ask|resize:320,240|key:9|key:9|key:9|keymod:9,3|key:13|resize:320,240")
check "focus moves in and Tab cycles inside" "$(frames "$out")" ";ask;no;yes;more;no;more;m-pick;"
check "Return on More opens the menu, which takes the keyboard" "$(events "$out")" "open;menu;"

# A menu inside the dialog: the first Escape closes only the menu, the second
# the dialog, and focus ends on ask.
out=$(drive "click:@ask|click:@more|shot:$test_root/menu.bmp|key:27|resize:320,240|key:27|resize:320,240")
check "escape closes the menu first, then the dialog" "$(events "$out")" "open;menu;menu-dismiss;dismiss;"
check "the menu sits above the dialog, below its trigger" "$(px "$test_root/menu.bmp" 90 158)" "40A060"
check "focus is back on ask after both close" "$(lastframe "$out")" "frame focus=ask open=0 hover=0"

# A press on the scrim with the menu open closes the menu only.
out=$(drive "click:@ask|click:@more|click:300,200|resize:320,240|click:300,200|resize:320,240")
check "a press outside closes the menu, then the dialog" "$(events "$out")" "open;menu;menu-dismiss;dismiss;"

# After it closes the window works again.
out=$(drive "click:@ask|key:27|resize:320,240|click:@bg")
check "the background works once the dialog is gone" "$(events "$out")" "open;dismiss;bg;"

# A modal opened from inside another: 100x32, red, centred at (110,104),
# above the outer one (200x64, purple, at (60,88)) and its own scrim.
out=$(drive "click:@nest|click:@o-in|shot:$test_root/nested.bmp|key:9|resize:320,240|click:@i1|resize:320,240")
check "the inner modal takes presses, Tab stays in it" "$(events "$out")" "nest;o-in;i1;"
check "the inner modal is painted over the outer one, and both scrims over the window" \
  "$(px "$test_root/nested.bmp" 112 106)/$(px "$test_root/nested.bmp" 62 90)/$(px "$test_root/nested.bmp" 300 20)" \
  "A02020/301850/343434"
# Only the centred placement covers (205,134); the outer modal's corner,
# where the inner one used to land, is (68,96).
check "the inner modal is centred in the window, not at the outer one's corner" \
  "$(px "$test_root/nested.bmp" 205 134)/$(px "$test_root/nested.bmp" 70 98)" "A02020/301850"
check "focus went into the inner modal and back to the outer one" "$(frames "$out")" ";nest;o1;o-in;i1;o-in;"

# Escape closes only the inner modal; the outer one keeps the keyboard, and
# a second Escape closes it and gives focus back to its trigger.
out=$(drive "click:@nest|click:@o-in|key:27|resize:320,240|key:9|resize:320,240|key:27|resize:320,240")
check "escape closes the inner modal, then the outer" "$(events "$out")" "nest;o-in;inner-dismiss;outer-dismiss;"
check "focus returns into the outer modal, then to nest" "$(frames "$out")" ";nest;o1;o-in;i1;o-in;o1;nest;"

# Two modals opened together: the later one is on top and takes the
# keyboard. Once it is closed, focus goes into the one still open, not back
# to the trigger behind it, so Return answers it.
out=$(drive "click:@two|resize:320,240|key:27|resize:320,240|key:13|resize:320,240")
check "two modals: the later one is closed first, then Return reaches the other" \
  "$(events "$out")" "two;side-dismiss;o1;"
check "focus goes to the top modal, then into the one left open" "$(frames "$out")" ";two;s1;o1;"

# A modal opened from inside a popover: 100x32, yellow, centred at (110,104)
# like the inner one, not at the popover's corner next to "pm" (120,186).
out=$(drive "click:@pm|click:@pm-open|shot:$test_root/popmodal.bmp")
check "a modal opens from inside a popover" "$(events "$out")" "pm;pm-open;"
check "the modal in a popover is centred in the window" \
  "$(px "$test_root/popmodal.bmp" 112 106)/$(px "$test_root/popmodal.bmp" 205 134)" "C0A020/C0A020"

echo "modal: $pass passed, $fail failed"
[ "$fail" -eq 0 ]
