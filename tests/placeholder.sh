#!/usr/bin/env bash
# Placeholder ink, checked in the framebuffer: an empty field and a filled
# field share the same black text colour and the same string, so the darkest
# pixel of each row band compares placeholder paint against value paint.
set -uo pipefail
cd "$(dirname "$0")/.."

dir=$(mktemp -d /tmp/mullion-placeholder.XXXXXX)
trap 'rm -rf -- "$dir"' EXIT

SDL_VIDEODRIVER=offscreen MULLION_EXIT_AFTER=30 \
  MULLION_DRIVE="wait:50|shot:$dir/shot.bmp" \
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
