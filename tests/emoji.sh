#!/usr/bin/env bash
# SPDX-License-Identifier: MPL-2.0
# Copyright (c) 2026 Cristian Moroaica. This Source Code Form is subject to the
# terms of the Mozilla Public License, v. 2.0. If a copy of the MPL was not
# distributed with this file, You can obtain one at https://mozilla.org/MPL/2.0/.
# Colour emoji drawn from a bitmap-strike fallback face, checked in the
# framebuffer: at 11, 14, 24 and 48 px the glyph must stay inside its own
# line box, stand on the text baseline, keep its colour, end where layout
# said the run ends, and leave the rows above and below it pixel-identical to
# a run that drew plain text instead.
set -uo pipefail
cd "$(dirname "$0")/.."

FONT=/usr/share/fonts/noto/NotoColorEmoji.ttf
if [ ! -f "$FONT" ]; then
  echo "  skip emoji: $FONT is not installed"
  exit 0
fi

dir=$(mktemp -d /tmp/mullion-emoji.XXXXXX)
trap 'rm -rf -- "$dir"' EXIT

# The button sits at the top; clicking it swaps every sample for plain text.
SDL_VIDEODRIVER=offscreen MULLION_EXIT_AFTER=30 \
  MULLION_DRIVE="shot:$dir/emoji.bmp|click:40,25|wait:50|shot:$dir/plain.bmp" \
  timeout 60 ./out/emoji > "$dir/metrics" 2> "$dir/err"
magick "$dir/emoji.bmp" -depth 8 "rgba:$dir/emoji.rgba"
magick "$dir/plain.bmp" -depth 8 "rgba:$dir/plain.rgba"

python3 - "$dir" <<'PY'
import sys
d = sys.argv[1]
W, H = 520, 280
PAD, GAP, BUTTON = 10, 6, 30

def load(name):
    raw = open(f"{d}/{name}.rgba", "rb").read()
    assert len(raw) == W * H * 4, f"{name}: {len(raw)} bytes"
    return raw

def px(img, x, y):
    i = (y * W + x) * 4
    return img[i], img[i + 1], img[i + 2]

def is_ink(p):     return min(p) < 200
def is_colour(p):  return max(p) - min(p) > 60

def scan(img, y0, y1, pred):
    """Bounding box of pixels matching pred within rows [y0, y1)."""
    box = None
    for y in range(max(0, y0), min(H, y1)):
        for x in range(W):
            if pred(px(img, x, y)):
                box = (x, y, x, y) if box is None else (min(box[0], x), min(box[1], y), max(box[2], x), max(box[3], y))
    return box

rows, fits, plain_h = {}, {}, None
for line in open(f"{d}/metrics"):
    f = line.strip().split(":")
    if f[0] == "row":   rows[int(f[1])] = tuple(int(v) for v in f[2:])
    if f[0] == "fit":   fits[int(f[1])] = tuple(int(v) for v in f[2:])
    if f[0] == "plain": plain_h = int(f[2])

passed = failed = 0
def check(name, ok, detail=""):
    global passed, failed
    if ok: passed += 1; print(f"  ok   {name}")
    else:  failed += 1; print(f"  FAIL {name}  {detail}")

check("app reported every row", sorted(rows) == [11, 14, 24, 48] and plain_h, f"{rows}")
emoji, plain = load("emoji"), load("plain")

# Row geometry, as layout stacks it: button, "above", the four samples, "below".
y = PAD + BUTTON + GAP
above = (y, plain_h); y += plain_h + GAP
bands = []
for n in [11, 14, 24, 48]:
    h = rows[n][0]
    bands.append((n, y, h)); y += h + GAP
below = (y, plain_h)

def same(y0, y1):
    return emoji[y0 * W * 4:y1 * W * 4] == plain[y0 * W * 4:y1 * W * 4]

check("row above the samples is untouched by them", same(above[0], above[0] + above[1]))
check("row below the samples is untouched by them", same(below[0], below[0] + below[1]))
check("row above has text in it", scan(emoji, above[0], above[0] + above[1], is_ink) is not None)

last_h = 0
for n, y0, h in bands:
    lh, asc, width, before_w = rows[n]
    baseline = y0 + asc
    tag = f"{n}px"
    # The gap under the row: nothing drawn for this row may reach into it.
    check(f"{tag}: gap below the row is clear", scan(emoji, y0 + h, y0 + h + GAP, is_ink) is None)
    check(f"{tag}: gap above the row is clear", scan(emoji, y0 - GAP, y0, is_ink) is None)
    ink = scan(emoji, y0, y0 + h, is_ink)
    col = scan(emoji, y0, y0 + h, is_colour)
    check(f"{tag}: emoji is drawn in colour", col is not None)
    if col is None:
        continue
    cx0, cy0, cx1, cy1 = col
    ch = cy1 - cy0 + 1
    check(f"{tag}: emoji fits the line box", ch <= h, f"ink {ch} > line {h}")
    check(f"{tag}: emoji is sized to the text", ch >= n * 0.6 and (cx1 - cx0 + 1) <= h + 2,
          f"ink {cx1 - cx0 + 1}x{ch} at size {n}, line {h}")
    check(f"{tag}: emoji grows with the size", ch > last_h, f"{ch} vs {last_h}")
    last_h = ch
    check(f"{tag}: emoji bottom sits on the baseline",
          baseline - 2 <= cy1 <= baseline + round(h * 0.2) + 1, f"bottom {cy1}, baseline {baseline}, line {y0}+{h}")
    check(f"{tag}: emoji sits between the words", PAD + before_w - 2 <= cx0 and cx1 <= PAD + width,
          f"x {cx0}..{cx1}, before ends {PAD + before_w}, run ends {PAD + width}")
    check(f"{tag}: run ends where layout measured", ink is not None and PAD + width - 4 <= ink[2] <= PAD + width + 1,
          f"ink ends {ink and ink[2]}, measured {PAD + width}")
    full, less, inside, after = fits[n]
    check(f"{tag}: fit at the run's width takes it all", full == 17, f"{full}")
    check(f"{tag}: fit one pixel short drops the last glyph", less < 17, f"{less}")
    check(f"{tag}: fit that cuts the emoji stops before it", inside == 7, f"{inside}")
    check(f"{tag}: fit right after the emoji keeps it whole", after == 11, f"{after}")

print(f"\nemoji: {passed} passed, {failed} failed")
sys.exit(1 if failed else 0)
PY
