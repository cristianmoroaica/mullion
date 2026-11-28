#!/usr/bin/env bash
# SPDX-License-Identifier: MPL-2.0
# Copyright (c) 2026 Cristian Moroaica. This Source Code Form is subject to the
# terms of the Mozilla Public License, v. 2.0. If a copy of the MPL was not
# distributed with this file, You can obtain one at https://mozilla.org/MPL/2.0/.
# Drives the capability showcase through the real binary and checks the pixels.
# Offscreen so the window is the size the app asked for: a tiling compositor
# would override it and every coordinate below would be wrong.
set -uo pipefail
cd "$(dirname "$0")/.."

shots=$(mktemp -d /tmp/mullion-showcase.XXXXXX)
trap 'rm -rf -- "$shots"' EXIT
mkdir -p "$shots"
pass=0; fail=0

check() {  # name, min-pixels-changed, a, b
  local name="$1" min="$2" a="$3" b="$4"
  local d
  d=$(magick compare -metric AE "$a" "$b" null: 2>&1 | head -1 | tr -d '()' | awk '{print $1}')
  if awk "BEGIN { exit !(${d:-0} > $min) }"; then
    echo "  ok   $name (${d} px changed)"; pass=$((pass+1))
  else
    echo "  FAIL $name: only ${d} px changed, expected more than $min"; fail=$((fail+1))
  fi
}

echo "showcase: images, selection, animation, absolute positioning"

SDL_VIDEODRIVER=offscreen MULLION_EXIT_AFTER=30 \
  MULLION_DRIVE="shot:$shots/sc-base.bmp|drag:120,300,300,300|shot:$shots/sc-select.bmp" \
  ./out/showcase >/dev/null 2>&1
check "dragging across a field paints a selection" 200 "$shots/sc-base.bmp" "$shots/sc-select.bmp"

# Tab three times to reach the overlay button, Return to press it, then let the
# animation run to completion before capturing.
SDL_VIDEODRIVER=offscreen MULLION_EXIT_AFTER=30 \
  MULLION_DRIVE="key:9|key:9|key:9|key:13|wait:500|shot:$shots/sc-overlay.bmp" \
  ./out/showcase >/dev/null 2>&1
check "an animated absolute overlay covers the window" 100000 "$shots/sc-base.bmp" "$shots/sc-overlay.bmp"

# Mid-animation the scrim must be partly transparent: identical to neither end.
SDL_VIDEODRIVER=offscreen MULLION_EXIT_AFTER=30 \
  MULLION_DRIVE="key:9|key:9|key:9|key:13|wait:90|shot:$shots/sc-mid.bmp" \
  ./out/showcase >/dev/null 2>&1
check "mid-animation differs from the start" 10000 "$shots/sc-base.bmp" "$shots/sc-mid.bmp"
check "mid-animation differs from the end" 5000 "$shots/sc-overlay.bmp" "$shots/sc-mid.bmp"

echo
echo "showcase: $pass passed, $fail failed"
[ $fail -eq 0 ]
