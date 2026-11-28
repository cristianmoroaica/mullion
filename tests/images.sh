#!/usr/bin/env bash
# SPDX-License-Identifier: MPL-2.0
# Copyright (c) 2026 Cristian Moroaica. This Source Code Form is subject to the
# terms of the Mozilla Public License, v. 2.0. If a copy of the MPL was not
# distributed with this file, You can obtain one at https://mozilla.org/MPL/2.0/.
# Image decoding against files made on the spot: every format the shim reads,
# an animation of each kind, a file with the wrong extension, and the ones
# that must be refused -- truncated, oversized, not an image, missing.
set -uo pipefail
cd "$(dirname "$0")/.."

dir=$(mktemp -d /tmp/mullion-images.XXXXXX)
trap 'rm -rf -- "$dir"' EXIT

magick -size 16x16 xc:'#2040c0' "$dir/good.png"
magick -size 24x16 xc:'#c04020' "$dir/good.jpg"
magick -size 40x30 xc:'#20c040' "$dir/good.gif"
magick -size 32x24 xc:'#c0c020' "$dir/good.webp"
magick -size 20x10 xc:red xc:blue -loop 0 "$dir/anim.gif"
magick -size 20x10 xc:red xc:blue -loop 0 "$dir/anim.webp"
# An APNG, red then blue, a tenth of a second each, and an animated WebP whose
# first frame is clear: a sticker's background has to stay see-through.
ffmpeg -v error -y -f lavfi -i "color=red:s=20x10:r=10:d=0.1" -f lavfi -i "color=blue:s=20x10:r=10:d=0.1" \
  -filter_complex "[0][1]concat=n=2:v=1[v]" -map "[v]" -plays 0 -f apng "$dir/anim.png"
magick -size 20x10 -delay 20 xc:none xc:lime -loop 0 "$dir/clear.webp"
# An animation wider than an animation may be decoded at: it shows still.
magick -size 2100x10 xc:red xc:blue -loop 0 "$dir/wide-anim.gif"
magick -size 1000x800 xc:'#2040c0' "$dir/big.png"
cp "$dir/good.png" "$dir/mislabeled.gif"
printf 'this is not an image\n' > "$dir/notimage.txt"
# A PNG cut after its header: the size reads fine, the pixels never arrive.
head -c 40 "$dir/good.png" > "$dir/truncated.png"
head -c 30 "$dir/good.webp" > "$dir/truncated.webp"
# Headers that promise 40000x40000. Nothing follows them, and nothing should
# be allocated for them either.
python3 - "$dir" <<'PY'
import struct, sys, zlib
d = sys.argv[1]
ihdr = struct.pack(">IIBBBBB", 40000, 40000, 8, 6, 0, 0, 0)
chunk = struct.pack(">I", len(ihdr)) + b"IHDR" + ihdr + struct.pack(">I", zlib.crc32(b"IHDR" + ihdr) & 0xffffffff)
open(d + "/huge.png", "wb").write(b"\x89PNG\r\n\x1a\n" + chunk)
# VP8X: flags, 3 reserved bytes, then canvas width-1 and height-1 as 24-bit.
w, h = 40000 - 1, 40000 - 1
vp8x = b"VP8X" + struct.pack("<I", 10) + bytes([0x00, 0, 0, 0]) + w.to_bytes(3, "little") + h.to_bytes(3, "little")
body = b"WEBP" + vp8x
# GIF: the logical screen size sits right after the signature.
open(d + "/huge.gif", "wb").write(b"GIF89a" + (60000).to_bytes(2, "little") + (60000).to_bytes(2, "little") + b"\x00\x00\x00")
open(d + "/huge.webp", "wb").write(b"RIFF" + struct.pack("<I", len(body)) + body)
PY

# A 1 MB picture cache, so the 1000x800 picture (3.2 MB whole) is over it.
SDL_VIDEODRIVER=offscreen MULLION_IMAGE_BUDGET_MB=1 MULLION_IMAGE_DIR="$dir" ./out/images
