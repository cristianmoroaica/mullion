#!/usr/bin/env bash
# SPDX-License-Identifier: MPL-2.0
# Copyright (c) 2026 Cristian Moroaica. This Source Code Form is subject to the
# terms of the Mozilla Public License, v. 2.0. If a copy of the MPL was not
# distributed with this file, You can obtain one at https://mozilla.org/MPL/2.0/.
# Placeholder ink, checked in the framebuffer: an empty field and a filled
# field share the same black text colour and the same string, so the darkest
# pixel of each row band compares placeholder paint against value paint. A
# drag across the empty field must select nothing and leave the caret at the
# field's start: the placeholder is not text.
set -uo pipefail
cd "$(dirname "$0")/.."

dir=$(mktemp -d /tmp/mullion-placeholder.XXXXXX)
trap 'rm -rf -- "$dir"' EXIT

SDL_VIDEODRIVER=offscreen MULLION_EXIT_AFTER=30 \
  MULLION_DRIVE="wait:50|shot:$dir/shot.bmp|drag:16,26,150,26|shot:$dir/drag.bmp" \
  timeout 60 ./out/placeholder > /dev/null 2> "$dir/err"
magick "$dir/shot.bmp" -depth 8 "rgba:$dir/shot.rgba"
read -r W H < <(magick identify -format '%w %h' "$dir/shot.bmp")

python3 - "$dir/shot.rgba" "$W" "$H" <<'PY'
import sys
path, W, H = sys.argv[1], int(sys.argv[2]), int(sys.argv[3])
raw = open(path, "rb").read()
assert len(raw) == W * H * 4, f"{len(raw)} bytes for {W}x{H}"
# Field rows in logical px (padding 10, height 32, gap 10), scaled to the shot.
scale = H / 94
def darkest(y0, y1):
    best = 255
    for y in range(int(y0 * scale), int(y1 * scale)):
        for x in range(int(14 * scale), int(240 * scale)):
            i = (y * W + x) * 4
            best = min(best, (raw[i] + raw[i + 1] + raw[i + 2]) // 3)
    return best
placeholder = darkest(12, 40)
value = darkest(54, 82)
print(f"  darkest ink: value={value} placeholder={placeholder}")
ok = value < 60 and placeholder > value + 60
print("  ok   placeholder is drawn lighter than typed text" if ok else
      "  FAIL placeholder is drawn like typed text")
sys.exit(0 if ok else 1)
PY
status=$?

magick "$dir/drag.bmp" -depth 8 "rgba:$dir/drag.rgba"
python3 - "$dir/drag.rgba" "$W" "$H" <<'PY' || status=1
import sys
path, W, H = sys.argv[1], int(sys.argv[2]), int(sys.argv[3])
raw = open(path, "rb").read()
scale = H / 94
# The selection highlight is blue over the white field; text and caret are grey.
tinted = 0
caret = None
for y in range(int(12 * scale), int(40 * scale)):
    for x in range(int(10 * scale), int(210 * scale)):
        i = (y * W + x) * 4
        r, g, b = raw[i], raw[i + 1], raw[i + 2]
        if b > r + 30:
            tinted += 1
        # The caret is the only full-ink column; the hint beside it is faint.
        if r < 60 and g < 60 and b < 60 and caret is None:
            caret = x / scale
print(f"  after a drag: highlighted pixels={tinted} caret x={caret}")
ok = tinted == 0 and caret is not None and caret < 16
print("  ok   an empty field's placeholder cannot be selected" if ok else
      "  FAIL an empty field's placeholder was selected like text")
sys.exit(0 if ok else 1)
PY
exit "$status"
