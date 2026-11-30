#!/usr/bin/env bash
# SPDX-License-Identifier: MPL-2.0
# Copyright (c) 2026 Cristian Moroaica. This Source Code Form is subject to the
# terms of the Mozilla Public License, v. 2.0. If a copy of the MPL was not
# distributed with this file, You can obtain one at https://mozilla.org/MPL/2.0/.
# The window's minimum size and app id, driven. "winfo" prints what SDL holds
# for the window (its size, the size the tree was laid out at, its minimum
# size and the app id hint); "winsize:w,h" asks SDL to resize the window, as
# a compositor's resize would, and SDL holds it at the minimum. SDL_APP_ID is
# unset, so the id read back is the one the app set.
set -uo pipefail
cd "$(dirname "$0")/.."

dir=$(mktemp -d /tmp/mullion-window.XXXXXX)
trap 'rm -rf -- "$dir"' EXIT
APP="$PWD/out/window"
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
  (cd "$dir" && env -u SDL_APP_ID SDL_VIDEODRIVER=offscreen MULLION_DRIVE="$1" MULLION_EXIT_AFTER=20 \
    timeout 60 "$APP" 2>/dev/null)
}
infos() { echo "$1" | grep '^window ' | tr '\n' ';'; }
lastframe() { echo "$1" | grep '^frame ' | tail -1; }

out=$(drive "winfo")
check "opens at its size, with its minimum and its app id" "$(infos "$out")" \
  "window size=320x240 laid=320x240 min=300x200 app_id=mullion-window-test;"

out=$(drive "winsize:100,100|winfo")
check "a resize below the minimum stops at the minimum" "$(infos "$out")" \
  "window size=300x200 laid=300x200 min=300x200 app_id=mullion-window-test;"
check "the tree is laid out at the minimum" "$(lastframe "$out")" "frame 300x200"

out=$(drive "winsize:250,500|winfo")
check "each axis is held on its own" "$(infos "$out")" \
  "window size=300x500 laid=300x500 min=300x200 app_id=mullion-window-test;"

out=$(drive "winsize:100,100|winsize:400,300|winfo")
check "above the minimum it resizes freely" "$(infos "$out")" \
  "window size=400x300 laid=400x300 min=300x200 app_id=mullion-window-test;"

out=$(export MULLION_WINDOW_PLAIN=1; drive "winfo|winsize:100,80|winfo")
check "without them: no minimum, no app id, any size" "$(infos "$out")" \
  "window size=320x240 laid=320x240 min=0x0 app_id=;window size=100x80 laid=100x80 min=0x0 app_id=;"

# A launch script that still exports SDL_APP_ID keeps working, and its id wins.
out=$(cd "$dir" && SDL_APP_ID=from-env SDL_VIDEODRIVER=offscreen MULLION_DRIVE="winfo" MULLION_EXIT_AFTER=20 \
  timeout 60 "$APP" 2>&1)
check "SDL_APP_ID in the environment wins over appId" "$(infos "$out")" \
  "window size=320x240 laid=320x240 min=300x200 app_id=from-env;"

echo "window: $pass passed, $fail failed"
[ "$fail" -eq 0 ]
