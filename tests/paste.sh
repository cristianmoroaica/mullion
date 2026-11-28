#!/usr/bin/env bash
# SPDX-License-Identifier: MPL-2.0
# Copyright (c) 2026 Cristian Moroaica. This Source Code Form is subject to the
# terms of the Mozilla Public License, v. 2.0. If a copy of the MPL was not
# distributed with this file, You can obtain one at https://mozilla.org/MPL/2.0/.
# Paste of what is not text: a picture on the clipboard is written whole to a
# file the app names, files copied in a file manager come back as local paths
# (escapes decoded, other schemes left out), and a field the app does not
# take a paste for still gets the clipboard's text.
set -uo pipefail
cd "$(dirname "$0")/.."

repo=$(pwd)
dir=$(mktemp -d /tmp/mullion-paste.XXXXXX)
trap 'rm -rf -- "$dir"' EXIT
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
  PASTE_OUT="$dir" SDL_VIDEODRIVER=offscreen MULLION_DRIVE="$1" MULLION_EXIT_AFTER=20 \
    timeout 60 "$repo/out/paste" 2>/dev/null
}

magick -size 40x30 xc:'#3c8cff' "$dir/picture.png"
printf 'file:///home/me/Pictures/caf%%C3%%A9%%20menu.jpg\r\n# a comment\r\nhttps://example.com/x\r\nfile://localhost/tmp/notes.txt\r\n' > "$dir/list.txt"
printf 'plain words' > "$dir/text.txt"
CTRL_V="keymod:118,64"

out=$(drive "click:120,26|clipfile:image/png,$dir/picture.png|$CTRL_V|wait:50")
check "a picture is taken and written as png" "$(grep '^paste:' <<<"$out" | tr '\n' ';')" \
  "paste:image:png:saved;paste:again:refused;"
check "the written file is the clipboard's bytes" "$(cmp -s "$dir/picture.png" "$dir/pasted-1.png" && echo same)" "same"
check "no text goes into the field it was taken for" "$(grep '^frame ' <<<"$out" | tail -1)" "frame taken= other="

out=$(drive "click:120,26|clipfile:text/uri-list,$dir/list.txt|$CTRL_V|wait:50")
check "copied files come back as paths, decoded, other lines left out" \
  "$(grep '^paste:' <<<"$out" | tr '\n' ';')" "paste:file:/home/me/Pictures/café menu.jpg;paste:file:/tmp/notes.txt;"

out=$(drive "click:120,68|clipfile:text/plain;charset=utf-8,$dir/text.txt|$CTRL_V|wait:50")
check "a field the app declines gets the text" "$(grep '^frame ' <<<"$out" | tail -1)" "frame taken= other=plain words"

echo "paste: $pass passed, $fail failed"
[ "$fail" -eq 0 ]
