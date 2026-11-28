#!/usr/bin/env bash
# SPDX-License-Identifier: MPL-2.0
# Copyright (c) 2026 Cristian Moroaica. This Source Code Form is subject to the
# terms of the Mozilla Public License, v. 2.0. If a copy of the MPL was not
# distributed with this file, You can obtain one at https://mozilla.org/MPL/2.0/.
# Playback against files made on the spot: a two-second clip whose first half
# is red and second half blue, in two containers, a clip red above and blue
# below, a tone in two formats, and a file that is not media. The native suite
# checks the transport and writes frame captures; this script checks their
# colours, then drives the player app the way a user would and reads the
# frame it shows.
set -uo pipefail
cd "$(dirname "$0")/.."
repo=$(pwd)

dir=$(mktemp -d /tmp/mullion-media.XXXXXX)
trap 'rm -rf -- "$dir"' EXIT

ffmpeg -v error -y \
  -f lavfi -i color=c=red:s=64x48:r=10:d=1 \
  -f lavfi -i color=c=blue:s=64x48:r=10:d=1 \
  -f lavfi -i sine=frequency=440:duration=2 \
  -filter_complex "[0][1]concat=n=2:v=1:a=0[v]" -map "[v]" -map 2:a \
  -c:v libx264 -pix_fmt yuv420p -preset ultrafast -c:a aac -shortest "$dir/clip.mp4"
ffmpeg -v error -y -f lavfi -i color=c=red:s=64x24:r=10:d=0.5 -f lavfi -i color=c=blue:s=64x24:r=10:d=0.5 \
  -filter_complex "[0][1]vstack[v]" -map "[v]" -c:v libx264 -pix_fmt yuv420p -preset ultrafast "$dir/split.mp4"
ffmpeg -v error -y -i "$dir/clip.mp4" -c:v libvpx -b:v 200k -c:a libvorbis "$dir/clip.webm"
ffmpeg -v error -y -f lavfi -i sine=frequency=440:duration=1.5 -c:a libvorbis "$dir/tone.ogg"
ffmpeg -v error -y -f lavfi -i sine=frequency=440:duration=1.5 -c:a libmp3lame "$dir/tone.mp3"
ffmpeg -v error -y \
  -f lavfi -i sine=frequency=330:duration=1 \
  -f lavfi -i sine=frequency=330:duration=1 \
  -filter_complex '[0:a]volume=0.02[quiet];[1:a]volume=0.9[loud];[quiet][loud]concat=n=2:v=0:a=1[out]' \
  -map '[out]' -c:a libvorbis "$dir/wave.ogg"
printf 'this is not a media file\n' > "$dir/notmedia.txt"
printf '#EXTM3U\n%s\n' "$dir/clip.mp4" > "$dir/list.m3u"

status=0
SDL_VIDEODRIVER=offscreen MULLION_MEDIA_TEST=1 MULLION_MEDIA_DIR="$dir" timeout 120 ./out/media || status=1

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

# The dominant channel of one pixel: r, g or b, or "dark" for near-black.
hue() {
  magick "$1" -format "%[fx:int(255*p{$2,$3}.r)] %[fx:int(255*p{$2,$3}.g)] %[fx:int(255*p{$2,$3}.b)]" info: 2>/dev/null |
    awk '{ if ($1 < 40 && $2 < 40 && $3 < 40) print "dark"; else if ($1 > $2 && $1 > $3) print "r"; else if ($3 > $1 && $3 > $2) print "b"; else print "g" }'
}

echo
echo "media: frames"
check "the frame at 1.5 s is blue" "$(hue "$dir/at1500.bmp" 32 24)" "b"
check "the frame at 0.5 s is red" "$(hue "$dir/at500.bmp" 32 24)" "r"
check "a still of the opening frame is red" "$(hue "$dir/still.bmp" 32 24)" "r"
check "a frame shows the right way up: red above" "$(hue "$dir/split-frame.bmp" 32 6)" "r"
check "a frame shows the right way up: blue below" "$(hue "$dir/split-frame.bmp" 32 42)" "b"
check "a still is the right way up: red above" "$(hue "$dir/split-still.bmp" 32 6)" "r"
check "a still is the right way up: blue below" "$(hue "$dir/split-still.bmp" 32 42)" "b"

echo
echo "media: player app"
# The picture box is 320x240 at (16,16); the clip is 4:3, so contain fills it.
# The play button sits under the progress bar.
out=$(cd "$dir" && SDL_VIDEODRIVER=offscreen MULLION_MEDIA_TEST=1 MULLION_MEDIA_FILE="$dir/clip.mp4" \
  MULLION_DRIVE="wait:1500|shot:$dir/app-first.bmp|click:56,297|wait:3500|shot:$dir/app-end.bmp" \
  MULLION_EXIT_AFTER=30 timeout 60 "$repo/out/player" 2>"$dir/app-err")
check "the app reports the file" "$(echo "$out" | head -1)" "ready 2000ms 64x48"
check "the app reports the end" "$(echo "$out" | sed -n 2p)" "ended"
check "the first frame shows before play" "$(hue "$dir/app-first.bmp" 176 136)" "r"
check "the last frame stays after the end" "$(hue "$dir/app-end.bmp" 176 136)" "b"
check "no runtime errors" "$(cat "$dir/app-err")" ""

echo
echo "media: a clip that loops, as a GIF does"
# The clip is drawn at (16,16) 320x240; Hide is at (16,268) 80x32, Report
# next to it. Red for the first second, blue for the second, then red again.
out=$(cd "$dir" && SDL_VIDEODRIVER=offscreen MULLION_MEDIA_TEST=1 MULLION_LOOP_TEST=1 MULLION_MEDIA_FILE="$dir/clip.mp4" MULLION_LOOP_OFFSCREEN="$dir/clip.webm" \
  MULLION_DRIVE="wait:1000|click:146,284|wait:900|shot:$dir/loop-blue.bmp|wait:1000|shot:$dir/loop-again.bmp|click:56,284|wait:1500|wait:50|click:146,284" \
  MULLION_EXIT_AFTER=30 timeout 60 "$repo/out/player" 2>"$dir/app-err")
check "a clip on screen plays, one off screen does not" "$(echo "$out" | grep "^clips" | head -1)" "clips 1 players 2"
check "it plays by itself" "$(hue "$dir/loop-blue.bmp" 176 136)" "b"
check "and starts over at its end" "$(hue "$dir/loop-again.bmp" 176 136)" "r"
check "hidden, it lets its player go" "$(echo "$out" | grep "^clips" | sed -n 2p)" "clips 0 players 1"

echo
echo "media: audio in the app"
out=$(cd "$dir" && SDL_VIDEODRIVER=offscreen MULLION_MEDIA_TEST=1 MULLION_MEDIA_FILE="$dir/tone.ogg" \
  MULLION_DRIVE="wait:1500|click:56,297|wait:3000|shot:$dir/app-audio.bmp" \
  MULLION_EXIT_AFTER=30 timeout 60 "$repo/out/player" 2>"$dir/app-err")
check "an audio file reports no picture" "$(echo "$out" | head -1)" "ready 1500ms 0x0"
check "and reaches its end" "$(echo "$out" | sed -n 2p)" "ended"
check "the picture box stays its background" "$(hue "$dir/app-audio.bmp" 176 136)" "dark"

echo
echo "media: speed in the app"
# The speed row sits under the buttons; 2x is its third button. At 2x the two
# second clip is over inside 1.6 s of pressing play, which at 1x it cannot be.
out=$(cd "$dir" && SDL_VIDEODRIVER=offscreen MULLION_MEDIA_TEST=1 MULLION_MEDIA_FILE="$dir/clip.mp4" \
  MULLION_DRIVE="wait:1500|click:144,346|click:56,297|wait:1600" MULLION_EXIT_AFTER=30 timeout 60 "$repo/out/player" 2>"$dir/app-err")
check "the app reports the rate it was given" "$(echo "$out" | sed -n 2p)" "rate 2"
check "and at 2x the clip is over in the time" "$(echo "$out" | sed -n 3p)" "ended"
check "no runtime errors at speed" "$(cat "$dir/app-err")" ""

echo
echo "media: waveform in the app"
out=$(cd "$dir" && SDL_VIDEODRIVER=offscreen MULLION_MEDIA_TEST=1 MULLION_WAVEFORM_TEST=1 \
  MULLION_MEDIA_FILE="$dir/wave.ogg" MULLION_DRIVE="wait:2000" \
  MULLION_EXIT_AFTER=15 timeout 60 "$repo/out/player" 2>"$dir/app-err")
wave_line=$(echo "$out" | grep '^waveform ' | head -1)
check "the Player callback returns twenty peaks" "$(echo "$wave_line" | awk '{print $2}')" "20"
quiet=$(echo "$wave_line" | awk '{print $3}')
loud=$(echo "$wave_line" | awk '{print $4}')
shape=$(awk -v q="$quiet" -v l="$loud" 'BEGIN { print (l > 0.05 && l > q * 8) ? "actual" : "flat" }')
check "the Player callback preserves the actual envelope" "$shape" "actual"
check "no runtime errors in waveform callback" "$(cat "$dir/app-err")" ""

echo
echo "media: a bad file in the app"
out=$(cd "$dir" && SDL_VIDEODRIVER=offscreen MULLION_MEDIA_TEST=1 MULLION_MEDIA_FILE="$dir/notmedia.txt" \
  MULLION_DRIVE="wait:1500|click:56,297|wait:300" MULLION_EXIT_AFTER=30 timeout 60 "$repo/out/player" 2>"$dir/app-err")
check "the app hears why" "$(echo "$out" | head -1)" "error: unrecognized file format"
check "and keeps running" "$(cat "$dir/app-err")" ""

echo
echo "media: $pass passed, $fail failed"
[ "$fail" -eq 0 ] && [ "$status" -eq 0 ]
